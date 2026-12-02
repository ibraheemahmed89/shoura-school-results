function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function makeToken() {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function adminHeaders(env) {
  return {
    apikey: env.SUPABASE_SECRET_KEY,
    "Content-Type": "application/json",
  };
}

async function verifyAdmin(request, env) {
  const auth = request.headers.get("Authorization") || "",
    token = auth.startsWith("Bearer ") ? auth.slice(7) : "";

  if (!token)
    return { error: "يجب تسجيل دخول المدير أولاً", status: 401 };

  const u = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
    },
  });

  if (!u.ok)
    return { error: "جلسة الدخول غير صالحة", status: 401 };

  const user = await u.json();

  const a = await fetch(
    `${env.SUPABASE_URL}/rest/v1/admin_users?user_id=eq.${encodeURIComponent(user.id)}&role=eq.admin&select=user_id&limit=1`,
    { headers: adminHeaders(env) }
  );

  if (!a.ok)
    return { error: "تعذر التحقق من صلاحية المدير", status: 500 };

  if (!(await a.json()).length)
    return {
      error: "ليس لديك صلاحية تنفيذ هذا الإجراء",
      status: 403,
    };

  return { success: true };
}

async function readJson(url, headers) {
  const r = await fetch(url, { headers });

  if (!r.ok)
    throw Error("تعذر قراءة بيانات قاعدة البيانات");

  return r.json();
}

const fields = [
  "first_month_1",
  "first_month_2",
  "first_month_3",
  "midyear",
  "second_month_1",
  "second_month_2",
  "final_exam",
];

function calculate(rows) {
  const marks = Object.fromEntries(
    fields.map((f) => [f, rows[f] ?? null])
  );

  const avg = (a) =>
    a.every((x) => x !== null)
      ? a.reduce((s, x) => s + Number(x), 0) / a.length
      : null;

  const first = avg(fields.slice(0, 3).map((f) => marks[f]));
  const second = avg(fields.slice(4, 6).map((f) => marks[f]));

  const effort =
    first !== null && marks.midyear !== null && second !== null
      ? (first + Number(marks.midyear) + second) / 3
      : null;

  const final =
    effort !== null && marks.final_exam !== null
      ? (effort + Number(marks.final_exam)) / 2
      : null;

  return {
    marks,
    first_term_average: first,
    second_term_average: second,
    annual_effort: effort,
    final_result: final,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health")
      return json({
        status: "ok",
        message: "نظام نتائج مدرسة الشورة الثانية يعمل",
        hasSupabaseUrl: !!env.SUPABASE_URL,
        hasSupabaseKey: !!env.SUPABASE_ANON_KEY,
        hasSupabaseSecretKey: !!env.SUPABASE_SECRET_KEY,
      });

    if (path === "/api/supabase-check") {
      try {
        const r = await fetch(
          `${env.SUPABASE_URL}/rest/v1/classes?select=id&limit=1`,
          { headers: { apikey: env.SUPABASE_SECRET_KEY } }
        );

        return json({
          connected: r.ok,
          httpStatus: r.status,
        });
      } catch {
        return json({ connected: false }, 500);
      }
    }

    if (path.startsWith("/api/admin/")) {
      if (
        request.method !== "POST" &&
        path !== "/api/admin/term-grades" &&
        path !== "/api/admin/results-status"
      )
        return json({ error: "طريقة الطلب غير مدعومة" }, 405);

      const auth = await verifyAdmin(request, env);

      if (!auth.success)
        return json({ error: auth.error }, auth.status);

      const headers = adminHeaders(env);

      // إضافة تلميذ جديد
      if (path === "/api/admin/students") {
        try {
          const b = await request.json();
          const full_name = String(b.full_name || "").trim();
          const class_id = Number(b.class_id);

          if (!full_name || full_name.length > 150)
            return json(
              { error: "أدخل اسم التلميذ بشكل صحيح" },
              400
            );

          if (!Number.isInteger(class_id) || class_id <= 0)
            return json(
              { error: "اختر الصف والشعبة بصورة صحيحة" },
              400
            );

          const cls = await readJson(
            `${env.SUPABASE_URL}/rest/v1/classes?id=eq.${class_id}&select=id&limit=1`,
            headers
          );

          if (!cls.length)
            return json(
              { error: "الصف المحدد غير موجود" },
              400
            );

          const r = await fetch(
            `${env.SUPABASE_URL}/rest/v1/students`,
            {
              method: "POST",
              headers: {
                ...headers,
                Prefer: "return=representation",
              },
              body: JSON.stringify({
                full_name,
                class_id,
              }),
            }
          );

          if (!r.ok)
            return json(
              { error: "تعذر حفظ التلميذ في قاعدة البيانات" },
              500
            );

          const created = await r.json();

          return json({
            success: true,
            message: "تمت إضافة التلميذ بنجاح",
            student: created[0],
          });
        } catch {
          return json(
            { error: "حدث خطأ أثناء إضافة التلميذ" },
            500
          );
        }
      }

      // قراءة حالة نشر النتائج
      if (
        path === "/api/admin/results-status" &&
        request.method === "GET"
      ) {
        try {
          const rows = await readJson(
            `${env.SUPABASE_URL}/rest/v1/exams?id=eq.1&select=published&limit=1`,
            headers
          );

          if (!rows.length)
            return json(
              { error: "لم يتم العثور على سجل النتائج" },
              404
            );

          return json({
            success: true,
            published: rows[0].published === true,
          });
        } catch {
          return json(
            { error: "تعذر قراءة حالة نشر النتائج" },
            500
          );
        }
      }

      // نشر النتائج أو إخفاؤها
      if (path === "/api/admin/set-results-published") {
        try {
          const b = await request.json();

          if (typeof b.published !== "boolean")
            return json(
              { error: "حالة النشر غير صحيحة" },
              400
            );

          const r = await fetch(
            `${env.SUPABASE_URL}/rest/v1/exams?id=eq.1`,
            {
              method: "PATCH",
              headers: {
                ...headers,
                Prefer: "return=representation",
              },
              body: JSON.stringify({
                published: b.published,
              }),
            }
          );

          if (!r.ok)
            return json(
              { error: "تعذر تحديث حالة النشر" },
              500
            );

          if (!(await r.json()).length)
            return json(
              { error: "لم يتم العثور على سجل النتائج" },
              404
            );

          return json({
            success: true,
            message: b.published
              ? "تم نشر النتائج بنجاح"
              : "تم إخفاء النتائج بنجاح",
          });
        } catch {
          return json(
            { error: "حدث خطأ أثناء تغيير حالة النشر" },
            500
          );
        }
      }

      // توليد رموز أولياء الأمور
      if (path === "/api/admin/generate-parent-codes") {
        try {
          const [students, existing] = await Promise.all([
            readJson(
              `${env.SUPABASE_URL}/rest/v1/students?select=id,full_name&order=id`,
              headers
            ),
            readJson(
              `${env.SUPABASE_URL}/rest/v1/parent_access?select=student_id`,
              headers
            ),
          ]);

          const ids = new Set(
            existing.map((x) => String(x.student_id))
          );

          const codes = [];
          const rows = [];

          for (const s of students) {
            if (ids.has(String(s.id))) continue;

            const code = makeToken();

            rows.push({
              student_id: s.id,
              token_hash: await sha256(code),
              is_active: true,
            });

            codes.push({
              student_id: s.id,
              student_name: s.full_name,
              code,
            });
          }

          if (rows.length) {
            const r = await fetch(
              `${env.SUPABASE_URL}/rest/v1/parent_access`,
              {
                method: "POST",
                headers: {
                  ...headers,
                  Prefer: "return=minimal",
                },
                body: JSON.stringify(rows),
              }
            );

            if (!r.ok)
              return json(
                { error: "تعذر حفظ الرموز" },
                500
              );
          }

          return json({
            success: true,
            created: codes.length,
            codes,
          });
        } catch {
          return json(
            { error: "حدث خطأ أثناء توليد الرموز" },
            500
          );
        }
      }

      // تحميل درجات الصف
      if (
        path === "/api/admin/term-grades" &&
        request.method === "GET"
      ) {
        try {
          const classId = url.searchParams.get("class_id");

          if (!/^\d+$/.test(classId || ""))
            return json(
              { error: "حدد الصف بصورة صحيحة" },
              400
            );

          const [students, subjects, grades] =
            await Promise.all([
              readJson(
                `${env.SUPABASE_URL}/rest/v1/students?class_id=eq.${classId}&select=id,full_name&order=full_name`,
                headers
              ),
              readJson(
                `${env.SUPABASE_URL}/rest/v1/subjects?select=id,name&order=id`,
                headers
              ),
              readJson(
                `${env.SUPABASE_URL}/rest/v1/student_term_grades?academic_year=eq.2026-2027&select=student_id,subject_id,assessment_key,mark&limit=10000`,
                headers
              ),
            ]);

          const studentIds = new Set(
            students.map((s) => String(s.id))
          );

          return json({
            success: true,
            students,
            subjects,
            grades: grades.filter(
              (g) => studentIds.has(String(g.student_id))
            ),
          });
        } catch (e) {
          return json({
            error: e.message || "تعذر تحميل الدرجات",
          }, 500);
        }
      }

      // حفظ الدرجات
      if (
        path === "/api/admin/term-grades" &&
        request.method === "POST"
      ) {
        try {
          const b = await request.json();

          if (
            b.academic_year !== "2026-2027" ||
            !Array.isArray(b.grades) ||
            !b.grades.length
          )
            return json(
              { error: "بيانات الدرجات غير صحيحة" },
              400
            );

          if (b.grades.length > 1500)
            return json(
              {
                error: "عدد الدرجات كبير؛ احفظ الصف على دفعات",
              },
              400
            );

          for (const g of b.grades) {
            if (
              !Number.isInteger(g.student_id) ||
              !Number.isInteger(g.subject_id) ||
              !fields.includes(g.assessment_key) ||
              typeof g.mark !== "number" ||
              !Number.isFinite(g.mark) ||
              g.mark < 0 ||
              g.mark > 100
            )
              return json(
                { error: "توجد درجة أو بيانات غير صحيحة" },
                400
              );
          }

          const payload = b.grades.map((g) => ({
            student_id: g.student_id,
            subject_id: g.subject_id,
            academic_year: b.academic_year,
            assessment_key: g.assessment_key,
            mark: g.mark,
          }));

          const r = await fetch(
            `${env.SUPABASE_URL}/rest/v1/student_term_grades?on_conflict=student_id,subject_id,academic_year,assessment_key`,
            {
              method: "POST",
              headers: {
                ...headers,
                Prefer:
                  "resolution=merge-duplicates,return=minimal",
              },
              body: JSON.stringify(payload),
            }
          );

          if (!r.ok)
            return json(
              {
                error:
                  "لم يتم حفظ الدرجات. تحقق من إعدادات الجدول والصلاحيات.",
              },
              500
            );

          return json({
            success: true,
            saved: payload.length,
          });
        } catch {
          return json(
            { error: "حدث خطأ أثناء حفظ الدرجات" },
            500
          );
        }
      }

      return json(
        { error: "المسار غير موجود" },
        404
      );
    }

    // عرض نتيجة ولي الأمر
    if (
      path === "/api/parent/result" &&
      request.method === "POST"
    ) {
      try {
        const b = await request.json();
        const code = String(b.code || "").trim();

        if (!/^[a-f0-9]{32}$/i.test(code))
          return json(
            { error: "الرمز غير صحيح" },
            400
          );

        const headers = adminHeaders(env);
        const hash = await sha256(code);

        const access = await readJson(
          `${env.SUPABASE_URL}/rest/v1/parent_access?token_hash=eq.${hash}&is_active=eq.true&select=student_id&limit=1`,
          headers
        );

        if (!access.length)
          return json(
            { error: "الرمز غير صحيح أو متوقف" },
            401
          );

        const exams = await readJson(
          `${env.SUPABASE_URL}/rest/v1/exams?id=eq.1&published=eq.true&select=id,title,month_name`,
          headers
        );

        if (!exams.length)
          return json({
            success: true,
            published: false,
            message: "النتائج لم تُنشر بعد",
          });

        const studentId = access[0].student_id;

        const [students, grades, subjects] =
          await Promise.all([
            readJson(
              `${env.SUPABASE_URL}/rest/v1/students?id=eq.${studentId}&select=id,full_name,class_id`,
              headers
            ),
            readJson(
              `${env.SUPABASE_URL}/rest/v1/student_term_grades?student_id=eq.${studentId}&academic_year=eq.2026-2027&select=subject_id,assessment_key,mark&limit=1000`,
              headers
            ),
            readJson(
              `${env.SUPABASE_URL}/rest/v1/subjects?select=id,name&order=id`,
              headers
            ),
          ]);

        if (!students.length)
          return json(
            { error: "لم يتم العثور على التلميذ" },
            404
          );

        const cls = await readJson(
          `${env.SUPABASE_URL}/rest/v1/classes?id=eq.${students[0].class_id}&select=name&limit=1`,
          headers
        );

        const result = subjects.map((sub) => {
          const rows = {};

          for (const f of fields) rows[f] = null;

          grades
            .filter(
              (g) => String(g.subject_id) === String(sub.id)
            )
            .forEach((g) => {
              if (fields.includes(g.assessment_key))
                rows[g.assessment_key] = Number(g.mark);
            });

          return {
            name: sub.name,
            ...calculate(rows),
          };
        });

        return json({
          success: true,
          published: true,
          academic_year: "2026-2027",
          student: {
            name: students[0].full_name,
            class_name: cls[0]?.name || "",
          },
          exam: exams[0],
          subjects: result,
        });
      } catch {
        return json(
          { error: "حدث خطأ أثناء عرض النتيجة" },
          500
        );
      }
    }

    return env.ASSETS.fetch(request);
  },
};
