FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends vmtouch && rm -rf /var/lib/apt/lists/*
# vmtouch maps the file at its current size, so start over now and then to cover its growth.
CMD ["sh", "-c", "while :; do timeout 10m vmtouch -q -l -m 16G /data/rozhlas.db; sleep 1; done"]
