
function json(data, status = 200) {
  return Response.json(data, { status });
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
  return [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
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

    // توليد رموز أولياء الأمور - للمدير فقط
    if (
      url.pathname === "/api/admin/generate-parent-codes" &&
      request.method === "POST"
    ) {
      try {
        const authorization =
          request.headers.get("Authorization") || "";

        const accessToken = authorization.startsWith("Bearer ")
          ? authorization.slice(7)
          : "";

        if (!accessToken) {
          return json(
            { error: "يجب تسجيل دخول المدير أولاً" },
            401
          );
        }

        // التحقق من جلسة Supabase الخاصة بالمدير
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
          return json(
            { error: "جلسة الدخول غير صالحة" },
            401
          );
        }

        const user = await userResponse.json();

        // التحقق من صلاحية المدير
        const adminResponse = await fetch(
          `${env.SUPABASE_URL}/rest/v1/admin_users?user_id=eq.${encodeURIComponent(user.id)}&role=eq.admin&select=user_id&limit=1`,
          {
            headers: {
              apikey: env.SUPABASE_SECRET_KEY
            }
          }
        );

        if (!adminResponse.ok) {
          return json(
            { error: "تعذر التحقق من صلاحية المدير" },
            500
          );
        }

        const admins = await adminResponse.json();

        if (!admins.length) {
          return json(
            { error: "ليس لديك صلاحية تنفيذ هذا الإجراء" },
            403
          );
        }

        // ترويسات الاتصال الإداري
        const headers = {
          apikey: env.SUPABASE_SECRET_KEY,
          "Content-Type": "application/json"
        };

        // جلب التلاميذ والرموز الموجودة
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

        if (
          !studentsResponse.ok ||
          !existingResponse.ok
        ) {
          return json(
            { error: "تعذر قراءة بيانات التلاميذ" },
            500
          );
        }

        const students = await studentsResponse.json();
        const existing = await existingResponse.json();

        const existingIds = new Set(
          existing.map(row => String(row.student_id))
        );

        const newCodes = [];
        const rows = [];

        for (const student of students) {
          if (existingIds.has(String(student.id))) {
            continue;
          }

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

        // حفظ بصمات الرموز فقط في قاعدة البيانات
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
            return json(
              {
                error: "لم يتم حفظ الرموز. لم نعرض أي رمز."
              },
              500
            );
          }
        }

        return json({
          success: true,
          created: newCodes.length,
          codes: newCodes,
          message:
            "احتفظ بهذه الرموز واطبعها الآن؛ لن نعرضها مرة أخرى."
        });

      } catch {
        return json(
          { error: "حدث خطأ أثناء توليد الرموز" },
          500
        );
      }
    }

    return env.ASSETS.fetch(request);
  }
};
