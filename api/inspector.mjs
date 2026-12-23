import api from "../lib/api.mjs";
import { toOriginal } from "../lib/vercel.mjs";

export default {
  async fetch(req) {
    const { request } = await toOriginal(req, "/api");
    return api(request);
  },
};
