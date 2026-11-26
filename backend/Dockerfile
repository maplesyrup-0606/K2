FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt gunicorn

COPY . .

ENV FLASK_APP=app.py

EXPOSE 5000

# One process (flask-limiter's in-memory store is per process, so adding
# workers would multiply every rate limit) but threaded, so one slow photo
# re-encode, Places lookup or SMTP round-trip no longer stalls every other
# request. --access-logfile - gives us request logs in `docker compose logs`.
CMD ["sh", "-c", "flask db upgrade && gunicorn -k gthread -w 1 --threads 8 --timeout 60 --access-logfile - -b 0.0.0.0:5000 app:app"]
