# Flask / Django (sync Python)

Full example: [examples/python/flask_app.py](../../examples/python/flask_app.py).

- `gateway.start()` runs the watcher in a background thread (call it once, e.g. in `create_app()` or Django's
  `AppConfig.ready()`; with gunicorn use `--preload` or start it in one worker only, or run `gateway.check_due()` from
  cron instead).
- Routes use the sync methods: `gateway.create_order(...)`, `gateway.check_order(id)`.
- Django: build the gateway in a module (e.g. `payments/walletgate.py`) and import it; set `WALLETGATE_STORE` to your
  PostgreSQL/MySQL URL so orders live in the same database server.
