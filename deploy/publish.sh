#!/usr/bin/env bash
# Publish the reviewed build and the testnet artwork, without operator credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
host=${DUROV_SSH_HOST:?Set DUROV_SSH_HOST to the deployment SSH host}
stage_only=false
case "${1:-}" in
    "") ;;
    --stage-only) stage_only=true ;;
    *) echo "Usage: deploy/publish.sh [--stage-only]" >&2; exit 2 ;;
esac
[[ $# -le 1 ]]
test -s dist/index.html
test -s var/mainnet-nft/v5/manifest.json
test -s var/mainnet-nft/v5/item-999.json
test -s var/mainnet-nft/images/part-1000.webp
test -s var/mainnet-nft/collection.json
test -s var/mainnet-nft/governance-11/manifest.json
test -s var/mainnet-nft/governance-11/collection.json
test -s var/mainnet-nft/puzzle-01/manifest.json
test -s var/mainnet-nft/puzzle-01/images/part-1000.webp
test -s var/testnet-nft/studio-01/item-999.json
test -s var/testnet-nft/item-999.json
test -s var/testnet-nft/v4/collection.json
test -s var/testnet-nft/v4/item-999.json
archive=$(mktemp -d)/durov-parts.tar.gz
paths=(dist server config/release.json config/testnet.json config/launch.json package.json package-lock.json
    deploy/durov-parts.service deploy/durov-parts-test.service deploy/test.env
    deploy/durov-parts.caddy deploy/activate.sh scripts/bot-setup.mjs
    scripts/indexer-rewards.mjs chain/build/NftCollection.json chain/build/NftItem.json chain/build/testnet-original.boc
    chain/testnet/pilot chain/testnet/bind-referral chain/testnet/registrar.mjs chain/testnet/model.mjs
    chain/testnet/wallets.mjs chain/testnet/files.mjs chain/testnet/run.mjs chain/testnet/live.mjs
    chain/testnet/v2-code.json chain/testnet/package.json chain/testnet/package-lock.json chain/testnet/cli.mjs
    chain/testnet/archive/{pilot-03.config,pilot-03.plan,pilot-03.release}.json
    chain/v4/{pilot,bind-referral} chain/testnet/v4/{cli,layout,model,operator,read,registrar}.mjs chain/testnet/v4/code.json
    chain/v4/build/{NftCollection,NftItem}.json chain/v4/public/{pilot-plan,pilot-setup,governance.preview}.json
    chain/mainnet/{release,registrar,referral-extension,referral-extension-signer,referral-extension-owner}.mjs chain/mainnet/build/{NftCollection,NftItem}.json
    chain/v5/build/{NftCollection,ReferralExtension}.json config/release-v4.json
    scripts/bot-branding.mjs assets/telegram/avatar.jpg assets/telegram/description.jpg assets/telegram/emoji/{figurine,share,vote}.tgs)
tar_args=()
if [[ $(uname -s) == Darwin ]]; then tar_args=(--no-xattrs --no-mac-metadata); fi
COPYFILE_DISABLE=1 tar "${tar_args[@]}" -czf "$archive" "${paths[@]}" -C var testnet-nft mainnet-nft
checksum=$(shasum -a 256 "$archive" | awk '{print $1}')
version=${checksum:0:20}
stage=$(ssh -o BatchMode=yes "$host" 'umask 077; mktemp -d /var/tmp/durov-release.XXXXXXXX')
[[ "$stage" =~ ^/var/tmp/durov-release\.[A-Za-z0-9]+$ ]]
scp -q "$archive" "$host:$stage/release.tgz"
ssh -o BatchMode=yes "$host" "set -eu; umask 022; cd '$stage'; echo '$checksum  release.tgz' | sha256sum --check --status; mkdir '$stage/payload'; tar --no-same-owner -xzf '$stage/release.tgz' -C '$stage/payload'; cd '$stage/payload'; npm ci --omit=dev --ignore-scripts --no-fund --no-audit >/dev/null"
if "$stage_only"; then
    echo "Prepared private release $version in $stage"
else
    ssh -o BatchMode=yes "$host" "cd '$stage/payload' && sudo -n /bin/bash deploy/activate.sh '$stage' '$version'"
fi
