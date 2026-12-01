
function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" }
  });
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)]
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function makeToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes]
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function adminHeaders(env) {
  return {
    apikey: env.SUPABASE_SECRET_KEY,
    "Content-Type": "application/json"
  };
}

// التحقق من صلاحية المدير
async function verifyAdmin(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const accessToken = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";

  if (!accessToken) {
    return { error: "يجب تسجيل دخول المدير أولاً", status: 401 };
  }

  const userResponse = await fetch(
    `${env.SUPABASE_URL}/auth/v1/user`,
    {
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken}`
      }
    }
  );

  if (!userResponse.ok) {
    return { error: "جلسة الدخول غير صالحة", status: 401 };
  }

  const user = await userResponse.json();

  const adminResponse = await fetch(
    `${env.SUPABASE_URL}/rest/v1/admin_users?user_id=eq.${encodeURIComponent(user.id)}&role=eq.admin&select=user_id&limit=1`,
    { headers: adminHeaders(env) }
  );

  if (!adminResponse.ok) {
    return { error: "تعذر التحقق من صلاحية المدير", status: 500 };
  }

  const admins = await adminResponse.json();

  if (!admins.length) {
    return { error: "ليس لديك صلاحية تنفيذ هذا الإجراء", status: 403 };
  }

  return { success: true };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // فحص عمل الخادم
    if (url.pathname === "/api/health") {
      return json({
        status: "ok",
        message: "نظام نتائج مدرسة الشورة الثانية يعمل",
        hasSupabaseUrl: Boolean(env.SUPABASE_URL),
        hasSupabaseKey: Boolean(env.SUPABASE_ANON_KEY),
        hasSupabaseSecretKey: Boolean(env.SUPABASE_SECRET_KEY)
      });
    }

    // فحص الاتصال بقاعدة البيانات
    if (url.pathname === "/api/supabase-check") {
      try {
        const response = await fetch(
          `${env.SUPABASE_URL}/rest/v1/classes?select=id&limit=1`,
          {
            headers: {
              apikey: env.SUPABASE_SECRET_KEY
            }
          }
        );

        return json({
          connected: response.ok,
          httpStatus: response.status,
          message: response.ok
            ? "تم الاتصال بقاعدة بيانات Supabase"
            : "توجد مشكلة في الاتصال"
        });
      } catch {
        return json({
          connected: false,
          message: "تعذر الاتصال بخادم Supabase"
        });
      }
    }

    // نشر النتائج أو إخفاؤها - للمدير فقط
    if (
      url.pathname === "/api/admin/set-results-published" &&
      request.method === "POST"
    ) {
      try {
        const auth = await verifyAdmin(request, env);

        if (!auth.success) {
          return json({ error: auth.error }, auth.status);
        }

        const body = await request.json();

        if (typeof body.published !== "boolean") {
          return json({ error: "حالة النشر غير صحيحة" }, 400);
        }

        const updateResponse = await fetch(
          `${env.SUPABASE_URL}/rest/v1/exams?id=eq.1`,
          {
            method: "PATCH",
            headers: {
              ...adminHeaders(env),
              Prefer: "return=representation"
            },
            body: JSON.stringify({
              published: body.published
            })
          }
        );

        if (!updateResponse.ok) {
          return json({
            error: "تعذر تحديث حالة نشر النتائج"
          }, 500);
        }

        const updated = await updateResponse.json();

        if (!updated.length) {
          return json({ error: "لم يتم العثور على الامتحان" }, 404);
        }

        return json({
          success: true,
          published: body.published,
          message: body.published
            ? "تم نشر النتائج بنجاح"
            : "تم إخفاء النتائج بنجاح"
        });
      } catch {
        return json({
          error: "حدث خطأ أثناء تغيير حالة النتائج"
        }, 500);
      }
    }

    // توليد رموز أولياء الأمور - للمدير فقط
    if (
      url.pathname === "/api/admin/generate-parent-codes" &&
      request.method === "POST"
    ) {
      try {
        const auth = await verifyAdmin(request, env);

        if (!auth.success) {
          return json({ error: auth.error }, auth.status);
        }

        const headers = adminHeaders(env);

        const [studentsResponse, existingResponse] =
          await Promise.all([
            fetch(
              `${env.SUPABASE_URL}/rest/v1/students?select=id,full_name&order=id`,
              { headers }
            ),
            fetch(
              `${env.SUPABASE_URL}/rest/v1/parent_access?select=student_id`,
              { headers }
            )
          ]);

        if (!studentsResponse.ok || !existingResponse.ok) {
          return json({
            error: "تعذر قراءة بيانات التلاميذ"
          }, 500);
        }

        const students = await studentsResponse.json();
        const existing = await existingResponse.json();

        const existingIds = new Set(
          existing.map(row => String(row.student_id))
        );

        const newCodes = [];
        const rows = [];

        for (const student of students) {
          if (existingIds.has(String(student.id))) continue;

          const token = makeToken();
          const tokenHash = await sha256(token);

          rows.push({
            student_id: student.id,
            token_hash: tokenHash,
            is_active: true
          });

          newCodes.push({
            student_id: student.id,
            student_name: student.full_name,
            code: token
          });
        }

        if (rows.length) {
          const insertResponse = await fetch(
            `${env.SUPABASE_URL}/rest/v1/parent_access`,
            {
              method: "POST",
              headers: {
                ...headers,
                Prefer: "return=minimal"
              },
              body: JSON.stringify(rows)
            }
          );

          if (!insertResponse.ok) {
            return json({
              error: "لم يتم حفظ الرموز. لم نعرض أي رمز."
            }, 500);
          }
        }

        return json({
          success: true,
          created: newCodes.length,
          codes: newCodes,
          message: "احتفظ بهذه الرموز واطبعها الآن؛ لن نعرضها مرة أخرى."
        });
      } catch {
        return json({
          error: "حدث خطأ أثناء توليد الرموز"
        }, 500);
      }
    }

    // عرض نتيجة التلميذ لولي الأمر
    if (
      url.pathname === "/api/parent/result" &&
      request.method === "POST"
    ) {
      try {
        if (!env.SUPABASE_SECRET_KEY) {
          return json({
            error: "إعدادات الخادم غير مكتملة"
          }, 500);
        }

        const body = await request.json();
        const code = String(body.code || "").trim();

        if (!/^[a-f0-9]{32}$/i.test(code)) {
          return json({ error: "الرمز غير صحيح" }, 400);
        }

        const headers = adminHeaders(env);
        const tokenHash = await sha256(code);

        const accessResponse = await fetch(
          `${env.SUPABASE_URL}/rest/v1/parent_access?token_hash=eq.${tokenHash}&is_active=eq.true&select=student_id&limit=1`,
          { headers }
        );

        if (!accessResponse.ok) {
          return json({ error: "تعذر التحقق من الرمز" }, 500);
        }

        const accessRows = await accessResponse.json();

        if (!accessRows.length) {
          return json({
            error: "الرمز غير صحيح أو متوقف"
          }, 401);
        }

        const studentId = accessRows[0].student_id;

        // البحث عن أحدث امتحان منشور فقط
        const examResponse = await fetch(
          `${env.SUPABASE_URL}/rest/v1/exams?published=eq.true&select=id,title,month_name&order=created_at.desc&limit=1`,
          { headers }
        );

        if (!examResponse.ok) {
          return json({
            error: "تعذر التحقق من نشر النتائج"
          }, 500);
        }

        const exams = await examResponse.json();

        if (!exams.length) {
          return json({
            success: true,
            published: false,
            message: "النتائج لم تُنشر بعد"
          });
        }

        const exam = exams[0];

        const studentResponse = await fetch(
          `${env.SUPABASE_URL}/rest/v1/students?id=eq.${encodeURIComponent(studentId)}&select=id,full_name,class_id&limit=1`,
          { headers }
        );

        if (!studentResponse.ok) {
          return json({
            error: "تعذر تحميل بيانات التلميذ"
          }, 500);
        }

        const studentRows = await studentResponse.json();

        if (!studentRows.length) {
          return json({
            error: "لم يتم العثور على التلميذ"
          }, 404);
        }

        const student = studentRows[0];

        const [classResponse, gradesResponse, subjectsResponse] =
          await Promise.all([
            fetch(
              `${env.SUPABASE_URL}/rest/v1/classes?id=eq.${encodeURIComponent(student.class_id)}&select=name&limit=1`,
              { headers }
            ),
            fetch(
              `${env.SUPABASE_URL}/rest/v1/grades?student_id=eq.${encodeURIComponent(studentId)}&exam_id=eq.${encodeURIComponent(exam.id)}&select=subject_id,mark,max_mark`,
              { headers }
            ),
            fetch(
              `${env.SUPABASE_URL}/rest/v1/subjects?select=id,name&order=id`,
              { headers }
            )
          ]);

        if (
          !classResponse.ok ||
          !gradesResponse.ok ||
          !subjectsResponse.ok
        ) {
          return json({
            error: "تعذر تحميل تفاصيل النتيجة"
          }, 500);
        }

        const classRows = await classResponse.json();
        const grades = await gradesResponse.json();
        const subjects = await subjectsResponse.json();

        const gradeMap = new Map(
          grades.map(grade => [
            String(grade.subject_id),
            grade
          ])
        );

        const resultSubjects = subjects.map(subject => {
          const grade = gradeMap.get(String(subject.id));

          return {
            name: subject.name,
            mark: grade ? Number(grade.mark) : null,
            max_mark: grade ? Number(grade.max_mark) : 100
          };
        });

        const complete =
          resultSubjects.length === 6 &&
          resultSubjects.every(item => item.mark !== null);

        const total = complete
          ? resultSubjects.reduce((sum, item) => sum + item.mark, 0)
          : null;

        const maximumTotal = complete
          ? resultSubjects.reduce((sum, item) => sum + item.max_mark, 0)
          : null;

        const average = complete && maximumTotal > 0
          ? (total / maximumTotal) * 100
          : null;

        return json({
          success: true,
          published: true,
          complete,
          student: {
            name: student.full_name,
            class_name: classRows[0]?.name || ""
          },
          exam: {
            title: exam.title,
            month_name: exam.month_name
          },
          subjects: resultSubjects,
          total,
          maximumTotal,
          average
        });
      } catch {
        return json({
          error: "حدث خطأ أثناء عرض النتيجة"
        }, 500);
      }
    }

    // بقية صفحات الموقع
    return env.ASSETS.fetch(request);
  }
};
