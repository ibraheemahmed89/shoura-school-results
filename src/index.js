
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({
        status: "ok",
        message: "نظام نتائج مدرسة الشورة الثانية يعمل",
        hasSupabaseUrl: Boolean(env.SUPABASE_URL),
        hasSupabaseKey: Boolean(env.SUPABASE_ANON_KEY)
      });
    }

    if (url.pathname === "/api/supabase-check") {
      try {
        const response = await fetch(
          `${env.SUPABASE_URL}/rest/v1/classes?select=id&limit=1`,
          {
            headers: {
              apikey: env.SUPABASE_ANON_KEY
            }
          }
        );

        return Response.json({
          connected: response.ok,
          httpStatus: response.status,
          message: response.ok
            ? "تم الاتصال بقاعدة بيانات Supabase"
            : "الاتصال وصل لكن توجد مشكلة في الاستجابة"
        });
      } catch (error) {
        return Response.json({
          connected: false,
          message: "تعذر الاتصال بخادم Supabase"
        });
      }
    }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(
        await fetch(new URL("/index.html", request.url)).then(r => r.text()),
        {
          headers: {
            "Content-Type": "text/html; charset=UTF-8"
          }
        }
      );
    }

    return new Response("Not Found", { status: 404 });
  }
};
