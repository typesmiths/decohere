# syntax=docker/dockerfile:1
# App Dev Container base for Decohere-scaffolded projects.
# projects/scaffold/tests/devcontainer-base-image.spec.ts checks what scaffolded apps rely on.
#
# Publish: forge docker (image name from the repository in the root package.json). Scaffolded apps:
#   FROM ghcr.io/typesmiths/decohere/devcontainer:<version>
#

FROM node:24-trixie-slim

RUN mkdir -p /commandhistory && touch /commandhistory/.bash_history && chown -R node /commandhistory && chmod -R a+rwX /commandhistory

ENV HISTFILE=/commandhistory/.bash_history

RUN SNIPPET="export PROMPT_COMMAND='history -a' && export HISTFILE=/commandhistory/.bash_history" \
	&& echo "$SNIPPET" >> "/home/node/.bashrc"

ARG USERNAME=node

# wget beside curl: Antigravity IDE downloads its server into the container with wget and has no
# curl fallback, so without it the IDE can't connect ("Error need wget to download server binary").
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git less openssh-client procps wget && rm -rf /var/lib/apt/lists/*

RUN npm install --global npm@latest && npm add --global pnpm@10

RUN mkdir -p /home/${USERNAME}/.config/pnpm /home/${USERNAME}/.pnpm-store && chown -R ${USERNAME}:${USERNAME} /home/${USERNAME}/.config /home/${USERNAME}/.pnpm-store && printf "store-dir=/home/${USERNAME}/.pnpm-store\n" > /home/${USERNAME}/.config/pnpm/rc

# gh from GitHub's own apt repository, pinned: Debian's is too old to add a PR to a merge queue.
# Bump GH_VERSION to a current release (https://github.com/cli/cli/releases) from time to time.
ARG GH_VERSION=2.106.0
RUN curl -fsSLo /usr/share/keyrings/githubcli-archive-keyring.gpg https://cli.github.com/packages/githubcli-archive-keyring.gpg \
	&& echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
	&& apt-get update && apt-get install -y --no-install-recommends gh=${GH_VERSION} && rm -rf /var/lib/apt/lists/*

# git signs in to GitHub through gh, for any user, once `gh auth login` has run or GH_TOKEN is
# set: the same helper `gh auth setup-git` writes, without each app patching its Dockerfile.
RUN git config --system --add credential.https://github.com.helper '' \
	&& git config --system --add credential.https://github.com.helper '!/usr/bin/gh auth git-credential' \
	&& git config --system --add credential.https://gist.github.com.helper '' \
	&& git config --system --add credential.https://gist.github.com.helper '!/usr/bin/gh auth git-credential'

# The Postgres 16 client (psql, pg_dump, pg_restore, pg_isready) from PGDG, to match the postgres:16
# a scaffolded app runs: Debian's own client is another major version.
RUN curl -fsSLo /usr/share/keyrings/postgresql.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
	&& echo "deb [signed-by=/usr/share/keyrings/postgresql.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
	&& apt-get update && apt-get install -y --no-install-recommends postgresql-client-16 && rm -rf /var/lib/apt/lists/*

RUN curl -sSfL https://raw.githubusercontent.com/auth0/auth0-cli/v1.39.0/install.sh | sh -s -- -b /usr/local/bin v1.39.0

RUN mkdir -p /home/${USERNAME}/.config/auth0 && chown -R ${USERNAME}:${USERNAME} /home/${USERNAME}/.config/auth0

ENV DECOHERE_TOOLS=1

RUN mkdir -p /workspace/node_modules && chown ${USERNAME}:${USERNAME} /workspace/node_modules && chmod 777 /workspace/node_modules

# VS Code / Cursor js-debug Auto Attach injects --require …/bootloader.js into
# NODE_OPTIONS. On a fresh Dev Container that path often does not exist yet
# (workspaceStorage file is only created after toggling Auto Attach), which crashes
# every Node command. If the injected path is missing, prefer the stable
# bootloader from the server extension install; otherwise strip the bad require.
RUN cat <<'EOF' >> "/home/${USERNAME}/.bashrc"
if [[ -n "${NODE_OPTIONS:-}" && "${NODE_OPTIONS}" == *"bootloader.js"* ]]; then
    _bootloader_path="$(printf '%s\n' "$NODE_OPTIONS" | sed -n 's/.*--require[= ]\([^[:space:]]*bootloader\.js\).*/\1/p')"
    if [[ -n "${_bootloader_path}" && ! -f "${_bootloader_path}" ]]; then
        _stable_bootloader="$(find /vscode/vscode-server /home/node/.vscode-server/extensions -name "bootloader.js" -path "*/ms-vscode.js-debug/*" 2>/dev/null | head -1)"
        if [[ -n "${_stable_bootloader}" ]]; then
            NODE_OPTIONS="${NODE_OPTIONS//${_bootloader_path}/${_stable_bootloader}}"
        else
            NODE_OPTIONS="$(printf '%s\n' "$NODE_OPTIONS" | sed -E 's#(^| )--require(=| )[[:graph:]]*bootloader\.js( |$)# #g; s#  +# #g; s#^ ##; s# $##')"
            unset VSCODE_INSPECTOR_OPTIONS
        fi
        export NODE_OPTIONS
        if [[ -z "$NODE_OPTIONS" ]]; then
            unset NODE_OPTIONS
        fi
    fi
    unset _bootloader_path _stable_bootloader
fi
EOF

USER ${USERNAME}
