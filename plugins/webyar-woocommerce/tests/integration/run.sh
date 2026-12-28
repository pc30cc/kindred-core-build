#!/usr/bin/env bash
# TEST ONLY: a disposable WordPress + WooCommerce for the chat's cart, on ONE
# machine, loopback only, fictitious data (docs/commerce/WOOCOMMERCE.md, "The
# cart in the chat").
#
#   run.sh up     MariaDB (127.0.0.1:33307) + WordPress + WooCommerce + the
#                 package this source builds (unsigned), served by `php -S`
#                 with 6 workers, so that two requests at once are a real race
#   run.sh test   cart_checks.py against it; every claim is read back from
#                 WooCommerce's own cart in a separate request.
#                 Results: $WYWC/cart.json
#   run.sh browser   the shipped widget in this shop's own pages, in a real
#                 browser (e2e/shopRealStore.spec.ts; run it after `test`).
#                 PLAYWRIGHT_CHROMIUM_PATH if Playwright's own is not installed
#   run.sh down   stops every process `up` started and deletes $WYWC
#
# EDITION=respok runs the RESPOK package the same way.
# WP_ARCHIVE (.tar.gz) and WC_ARCHIVE (the release .zip) name local copies;
# without them both are fetched from GitHub. Neither is ever committed.
#
# Needs: php >= 7.4 (mysqli, curl, gd, zip, mbstring), mariadb-server, python3
# with requests, unzip, node with the repository's node_modules.
set -euo pipefail

WYWC=/tmp/wywc
SOCK=$WYWC/my.sock
SITE=$WYWC/site
PORT=8051
EDITION=${EDITION:-webyar}
WP_VERSION=${WP_VERSION:-6.8.3}
WC_VERSION=${WC_VERSION:-9.4.0}
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../../.." && pwd)
BASE=http://127.0.0.1:$PORT

sql() { mariadb --socket=$SOCK -uroot "$@"; }

up() {
  mkdir -p "$WYWC"/{src,packages}
  node "$REPO/scripts/build-plugin-test-packages.mjs" "$WYWC/packages"
  local wp=${WP_ARCHIVE:-$WYWC/src/wp.tar.gz} wc=${WC_ARCHIVE:-$WYWC/src/wc.zip}
  [ -f "$wp" ] || curl -fsSL -o "$wp" "https://codeload.github.com/WordPress/WordPress/tar.gz/refs/tags/$WP_VERSION"
  [ -f "$wc" ] || curl -fsSL -o "$wc" "https://github.com/woocommerce/woocommerce/releases/download/$WC_VERSION/woocommerce.zip"
  rm -rf "$SITE" && mkdir -p "$SITE"
  tar xzf "$wp" --strip-components=1 -C "$SITE"
  unzip -q "$wc" -d "$SITE/wp-content/plugins"
  unzip -q "$WYWC/packages/$EDITION-woocommerce.zip" -d "$SITE/wp-content/plugins"
  mkdir -p "$SITE/wp-content/mu-plugins"
  cp "$HERE/shop-rules.php" "$SITE/wp-content/mu-plugins/"

  if [ ! -d "$WYWC/mysql/mysql" ]; then
    mariadb-install-db --user=root --datadir="$WYWC/mysql" --auth-root-authentication-method=normal >"$WYWC/mysql-init.log" 2>&1
  fi
  mariadbd --user=root --datadir="$WYWC/mysql" --socket=$SOCK --pid-file=$WYWC/my.pid \
    --bind-address=127.0.0.1 --port=33307 --innodb-buffer-pool-size=64M --max-connections=40 \
    --performance-schema=OFF </dev/null >"$WYWC/mysqld.log" 2>&1 &
  for _ in $(seq 30); do [ -S $SOCK ] && sql -e 'SELECT 1' >/dev/null 2>&1 && break; sleep 1; done
  sql -e "CREATE USER IF NOT EXISTS 'wc'@'127.0.0.1' IDENTIFIED BY 'wcpass'; DROP DATABASE IF EXISTS wc; CREATE DATABASE wc CHARACTER SET utf8mb4; GRANT ALL ON wc.* TO 'wc'@'127.0.0.1';"

  cat >"$SITE/wp-config.php" <<PHP
<?php
define('DB_NAME', 'wc'); define('DB_USER', 'wc'); define('DB_PASSWORD', 'wcpass'); define('DB_HOST', '127.0.0.1:33307');
define('DB_CHARSET', 'utf8mb4'); define('DB_COLLATE', '');
foreach (array('AUTH_KEY','SECURE_AUTH_KEY','LOGGED_IN_KEY','NONCE_KEY','AUTH_SALT','SECURE_AUTH_SALT','LOGGED_IN_SALT','NONCE_SALT') as \$k) { define(\$k, hash('sha256', 'test-only ' . \$k)); }
define('WP_HOME', '$BASE'); define('WP_SITEURL', '$BASE');
define('WP_HTTP_BLOCK_EXTERNAL', true); define('DISABLE_WP_CRON', true); define('AUTOMATIC_UPDATER_DISABLED', true);
define('WP_DEBUG', true); define('WP_DEBUG_DISPLAY', false); define('WP_DEBUG_LOG', '$WYWC/debug.log');
\$table_prefix = 'wp_';
if (!defined('ABSPATH')) define('ABSPATH', __DIR__ . '/');
require_once ABSPATH . 'wp-settings.php';
PHP
  (cd "$SITE" && php -d memory_limit=512M "$HERE/seed.php" "$SITE" "$EDITION" "$BASE" install)
  (cd "$SITE" && php -d memory_limit=512M "$HERE/seed.php" "$SITE" "$EDITION" "$BASE" seed >"$WYWC/shop.json")

  (cd "$SITE" && PHP_CLI_SERVER_WORKERS=6 exec setsid php -S 127.0.0.1:$PORT -d memory_limit=256M </dev/null >"$WYWC/php.log" 2>&1) &
  for _ in $(seq 30); do curl -fsS -o /dev/null "$BASE/?seen=1" 2>/dev/null && break; sleep 1; done
  pgrep -f "php -S 127.0.0.1:$PORT" >"$WYWC/php.pids"
  echo "WooCommerce $WC_VERSION on WordPress $WP_VERSION, edition $EDITION: $BASE/"
}

checks() {
  python3 "$HERE/cart_checks.py" "$BASE" "$EDITION" "$WYWC/shop.json" $SOCK >"$WYWC/cart.json" && local r=PASS || local r=FAIL
  python3 -c "import json;d=json.load(open('$WYWC/cart.json'));print('cart:',d['passed'],'/',d['passed']+d['failed']);[print('  FAILED',f) for f in d['failures']]"
  echo "overall: $r"
  [ $r = PASS ]
}

browser() {
  local shop; shop=$(python3 -c "
import json, sys
s = json.load(open('$WYWC/shop.json'))
print(json.dumps({
  'kind': 'woocommerce', 'base': '$BASE', 'web': ['https://app.example.test', 'https://api.example.test'], 'secret': 'test-secret-woo-aaaaaaaaaaaaaaaaaaaa',
  'workspace': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'installation': '11111111-1111-4111-8111-111111111111', 'connection': 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  'shoe': {'id': str(s['shoe']), 'path': '/?post_type=product&p=%d' % s['shoe'], 'choose': ['Black', '42'], 'refused': ['White', '42'], 'unit': '\$110.00'},
  'plain': {'id': str(s['plain']), 'path': '/?post_type=product&p=%d' % s['plain']},
  'cart': {'path': '/?test_cart=1', 'count': '\"count\":(\\\\d+)', 'none': '^never\$'}, 'shown': '#test-mini-cart',
}))")
  (cd "$REPO" && E2E_REAL_STORE=$shop npx playwright test e2e/shopRealStore.spec.ts --trace off)
}

down() {
  [ -f "$WYWC/php.pids" ] && xargs -r kill <"$WYWC/php.pids" 2>/dev/null || true
  [ -f $WYWC/my.pid ] && kill "$(cat $WYWC/my.pid)" 2>/dev/null || true
  for _ in $(seq 20); do [ -f $WYWC/my.pid ] || break; sleep 1; done
  rm -rf "$WYWC"
  echo "stopped; $WYWC removed"
}

case "${1:-}" in
  up) up ;;
  test) checks ;;
  browser) browser ;;
  down) down ;;
  *) echo "usage: $0 up|test|browser|down" >&2; exit 2 ;;
esac
