import hook from "../lib/hook.mjs";
import { toOriginal } from "../lib/vercel.mjs";

export default {
  async fetch(req) {
    const { request, context } = await toOriginal(req, "/h");
    try {
      return await hook(request, context);
    } catch (err) {
      return new Response(err.message, { status: err.status || 500 });
    }
  },
};
