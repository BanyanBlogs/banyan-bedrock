import http from "node:http";
import { createRssHandler } from "./rss-lib.mjs";

const port = Number(process.env.PORT || 8787);
const handleRss = createRssHandler();

const server = http.createServer(async (req, res) => {
  const handled = await handleRss(req, res);
  if (!handled) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(
      JSON.stringify({
        service: "banyan-rss-backend",
        endpoints: [
          "GET  /api/rss/feeds?branch=news",
          "POST /api/rss/feeds",
          "DELETE /api/rss/feeds?id=...",
          "GET  /api/rss/items?branch=news&limit=40&refresh=1",
          "GET  /api/rss/fetch?url=...",
          "POST /api/rss/sync",
          "GET  /api/rss/all.xml",
          "GET  /api/rss/board/:slug.xml",
        ],
      }),
    );
  }
});

server.listen(port, () => {
  console.log(`Banyan RSS backend listening on http://localhost:${port}`);
});
