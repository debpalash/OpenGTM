FROM opengtm-api-go:local AS api
FROM opengtm-worker-go:local AS worker
FROM opengtm-scheduler-go:local AS scheduler
FROM opengtm-mcp-go:local AS mcp
FROM opengtm-desktop-ai:local AS inference
FROM opengtm-browser:local
USER root
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates postgresql-common redis-server \
 && echo 'create_main_cluster = false' >> /etc/postgresql-common/createcluster.conf \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
 && echo 'deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main' > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update && apt-get install -y --no-install-recommends postgresql-16 \
 && rm -rf /var/lib/apt/lists/* && useradd --system --create-home opengtm && useradd --system --no-create-home inference
COPY --from=api /api /opengtm-migrate /opt/opengtm/
COPY --from=worker /worker /opt/opengtm/
COPY --from=scheduler /opengtm-scheduler /opt/opengtm/
COPY --from=mcp /opengtm-mcp /opt/opengtm/
COPY --from=inference /ai /opt/opengtm/ai
COPY engine.py maintenance.py /opt/opengtm/
COPY wsl.conf /etc/wsl.conf
RUN chmod 755 /opt/opengtm/engine.py && echo 'opengtm-desktop-v1' > /etc/opengtm-engine
