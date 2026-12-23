// Small store over the Upstash Redis REST API, with the Netlify Blobs calls the app uses.
// Keys look like "<bin>/<id>" or "<bin>"; each bin is one hash, so listing it is one command.
async function redis(...command) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw Object.assign(new Error("Storage is not connected yet."), { status: 503 });
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(command),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    console.error("redis", command[0], res.status, data.error);
    throw Object.assign(new Error("Storage is unavailable right now."), { status: 503 });
  }
  return data.result;
}

export function getStore(name) {
  const split = (key) => {
    const [bin, id = "_"] = key.split("/");
    return [`webhook-lab:${name}:${bin}`, id];
  };
  return {
    async get(key) {
      const value = await redis("HGET", ...split(key));
      return value == null ? null : JSON.parse(value);
    },
    setJSON: (key, value) => redis("HSET", ...split(key), JSON.stringify(value)),
    delete: (key) => redis("HDEL", ...split(key)),
    async list({ prefix }) {
      const bin = prefix.replace(/\/$/, "");
      const ids = await redis("HKEYS", split(bin)[0]);
      return { blobs: ids.map((id) => ({ key: `${bin}/${id}` })) };
    },
  };
}
