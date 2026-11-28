#!/usr/bin/env bash
# Run as root on the one application host.
set -euo pipefail
stage=$1
version=$2
[[ "$version" =~ ^[0-9a-f]{20}$ && "$stage" =~ ^/var/tmp/durov-release\.[A-Za-z0-9]+$ && -d "$stage/payload" ]]
base=/srv/durov-parts
release=$base/releases/$version
fragment=/etc/caddy/durov-parts.caddy
caddyfile=/etc/caddy/Caddyfile
units=(durov-parts.service durov-parts-test.service)
exec 9>/run/lock/durov-parts-deploy.lock
flock -x 9
install -d -m 0755 "$base/releases"
if [[ ! -f "$release/.ready" ]]; then
    staging=$(mktemp -d "$base/releases/.assembling.XXXXXX")
    cp -R "$stage/payload/." "$staging/"
    chown -R root:root "$staging"
    chmod -R u=rwX,go=rX "$staging"
    # WebViews can still request content-addressed chunks from an already open release.
    for prior in "$base"/releases/*; do
        if [[ -f "$prior/.ready" && -d "$prior/dist/bundles" ]]; then
            cp -aln "$prior/dist/bundles/." "$staging/dist/bundles/"
        fi
    done
    touch "$staging/.ready"
    mv -T "$staging" "$release"
fi
previous=$(readlink "$base/current" || true)
if [[ -e "$fragment" ]] && ! cmp -s "$fragment" "$release/deploy/durov-parts.caddy"; then
    [[ -n "$previous" ]] && cmp -s "$fragment" "$previous/deploy/durov-parts.caddy" || { echo 'Виртуальный хост был изменён вне проекта.' >&2; exit 1; }
fi
needs_import=false
if ! grep -Fqx "import $fragment" "$caddyfile"; then
    if grep -Eq '^[[:space:]]*durov[.]grampump[.]app([ ,{]|$)' "$caddyfile"; then
        echo 'Домен уже обслуживается другим блоком Caddy.' >&2; exit 1
    fi
    needs_import=true
fi
atomic_install() {
    local tmp
    tmp=$(mktemp "$2.durov.XXXXXXXX")
    install -m 0644 "$1" "$tmp"
    mv -fT "$tmp" "$2"
}
switch_release() { ln -s "$1" "$base/.switch.$$" && mv -Tf "$base/.switch.$$" "$base/current"; }
backup=$(mktemp -d /etc/caddy/.durov-deploy.XXXXXXXX)
cp -p "$caddyfile" "$backup/Caddyfile"
if [[ -e "$fragment" ]]; then cp -p "$fragment" "$backup/fragment"; fi
for unit in "${units[@]}"; do
    if [[ -f "/etc/systemd/system/$unit" ]]; then cp -p "/etc/systemd/system/$unit" "$backup/$unit"; fi
done
import_installed=false
fragment_installed=false
rollback() {
    trap - ERR
    set +e
    if "$import_installed"; then atomic_install "$backup/Caddyfile" "$caddyfile"; fi
    if "$fragment_installed"; then
        if [[ -f "$backup/fragment" ]]; then atomic_install "$backup/fragment" "$fragment"; else unlink "$fragment"; fi
    fi
    if [[ -n "$previous" ]]; then switch_release "$previous"; fi
    for unit in "${units[@]}"; do
        if [[ -f "$backup/$unit" ]]; then
            atomic_install "$backup/$unit" "/etc/systemd/system/$unit"
        elif [[ -e "/etc/systemd/system/$unit" ]]; then
            systemctl disable --now "$unit" >/dev/null 2>&1
            unlink "/etc/systemd/system/$unit"
        fi
    done
    systemctl daemon-reload
    for unit in "${units[@]}"; do
        if [[ -f "$backup/$unit" ]]; then systemctl restart "$unit"; fi
    done
    systemctl reload caddy
    echo 'Новая версия не прошла проверку, предыдущая восстановлена.' >&2
    exit 1
}
trap rollback ERR
for unit in "${units[@]}"; do atomic_install "$release/deploy/$unit" "/etc/systemd/system/$unit"; done
switch_release "$release"
systemctl daemon-reload
systemctl enable "${units[@]}"
systemctl restart "${units[@]}"
for port in 9482 9483; do
    healthy=false
    for attempt in {1..20}; do
        if curl -fs --max-time 2 "http://127.0.0.1:$port/healthz" | python3 -c 'import json,sys; x=json.load(sys.stdin); sys.exit(0 if x.get("service")=="durov-parts" and x.get("ok") is True else 1)' 2>/dev/null; then healthy=true; break; fi
        sleep 1
    done
    "$healthy"
done
if ! cmp -s "$release/deploy/durov-parts.caddy" "$fragment"; then
    atomic_install "$release/deploy/durov-parts.caddy" "$fragment"
    fragment_installed=true
fi
if "$needs_import"; then
    cp -p "$backup/Caddyfile" "$backup/Caddyfile.candidate"
    printf '\nimport %s\n' "$fragment" >> "$backup/Caddyfile.candidate"
    cmp -s "$caddyfile" "$backup/Caddyfile"
    atomic_install "$backup/Caddyfile.candidate" "$caddyfile"
    import_installed=true
fi
caddy validate --config "$caddyfile" --adapter caddyfile >/dev/null
systemctl reload caddy
systemctl is-active "${units[@]}"
trap - ERR
printf 'Release %s\n' "$version"
