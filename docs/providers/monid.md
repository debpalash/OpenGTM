# Monid web search

Set the following in the server environment and restart the API and worker.

```dotenv
MONID_API_KEY=your-monid-key
# Optional explicit provider order after keyless search
# SEARCH_FALLBACK_ORDER=monid,firecrawl
```

[Create a key](https://app.monid.ai/access/api-keys) only if you want to pay for
searches across your workspaces. Without a key Monid stays off. By default it
runs after Firecrawl and before Keenable. If you already set a custom order, add `monid` to it.

When lead research or an AI column needs web search, OpenGTM sends the query
(up to 400 characters) through [Monid](https://docs.monid.ai/api/run.html)
to [Tavily Search](https://monid.ai/tools/tavily). Queries can contain customer
data. Basic search returns up to 20 titles, links and snippets. It works without
a browser sidecar. Failed or incomplete runs yield no hits and search can
continue to the next configured engine.
