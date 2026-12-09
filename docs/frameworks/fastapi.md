# FastAPI

Full example: [examples/python/fastapi_app.py](../../examples/python/fastapi_app.py).

- Start the watcher in the lifespan: `task = asyncio.create_task(gateway.run())`.
- Use the async methods in routes: `await gateway.acreate_order(...)`, `await gateway.acheck_order(id)`.
- Serve `/widget/walletgate-widget.js` as a static file and mount it with `statusUrl` pointing at your status route.
- With several workers (`uvicorn --workers 4`) every worker runs a watcher; that is safe (payments complete once), but
  use MySQL/PostgreSQL/MongoDB instead of SQLite and consider running the watcher in one process only.
