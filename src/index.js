export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({
        status: "ok",
        message: "نظام نتائج مدرسة الشورة الثانية يعمل"
      });
    }

    return new Response("School Results API", {
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
};
