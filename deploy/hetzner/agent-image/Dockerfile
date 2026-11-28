FROM ghcr.io/anomalyco/opencode:2.4.2@sha256:04c029de93349712b64cc7da6c8400b9ab3e03ca068b98cfe0df11688ba51a30 AS opencode

FROM ghcr.io/block/buzz-sprig:sha-6530b58@sha256:17facfc7608d8ddb33bc056c9aaba1098f4ef6abe5655702fbfd7584d1f74d76

USER root
COPY --from=opencode /usr/local/bin/opencode /usr/local/bin/opencode
COPY --from=opencode /usr/lib/libstdc++.so.6* /usr/lib/libgcc_s.so.1* /usr/lib/

ARG TARGETARCH
ARG BROWSE_VERSION=0.1.5
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) browse_target=linux-x64-musl; integrity='sha512-L+SWZ6EjRa5/WV8E3X7jCWajWm6RZcDmf9eQdKxmYjzvxFgwR7rMPq2AItYV9lGdcBLUigjfEZsx4dfoEpVG9Q==' ;; \
      arm64) browse_target=linux-arm64-musl; integrity='sha512-omMVCzIg/Xxawvpi86KAcegI57UcxSaFfL58HDvMrmeOeq5RL6cq2QRIMsUSy7ProfnaJCgraltsbm3IRMsbnQ==' ;; \
      *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    url="https://registry.npmjs.org/@opencode/browse-${browse_target}/-/browse-${browse_target}-${BROWSE_VERSION}.tgz"; \
    curl -fsSL "$url" -o /tmp/browse.tgz; \
    expected=$(printf '%s' "${integrity#sha512-}" | base64 -d | od -A n -v -t x1 | tr -d ' \t\r\n'); \
    actual=$(sha512sum /tmp/browse.tgz | awk '{print $1}'); \
    [ "$actual" = "$expected" ]; \
    tar -xzf /tmp/browse.tgz -C /tmp package/bin/browse; \
    install -m 0755 /tmp/package/bin/browse /usr/local/bin/browse; \
    rm -rf /tmp/browse.tgz /tmp/package

COPY studio-agent-entrypoint /usr/local/bin/studio-agent-entrypoint
RUN chmod 0755 /usr/local/bin/studio-agent-entrypoint
ENV OPENCODE_BROWSER_AUTO_UPDATE=off
USER agent
ENTRYPOINT ["/usr/local/bin/studio-agent-entrypoint"]
