<?php
/**
 * The real OpenCart 3.0 and 4.1 controllers on the stand-in shop of
 * opencart.php. Run by run.php, once per side and version:
 *
 *   php wrappers.php <admin|catalog> <3|4>
 *
 * Prints {"passed": n, "failures": [{"name", "detail"}]}.
 */
require __DIR__ . '/opencart.php';

use WebYar\OpenCart\Connection;
use WebYar\OpenCart\Db;
use WebYar\OpenCart\LocalKey;
use WebYar\OpenCart\Pairing;
use WebYar\OpenCart\Settings;
use WebYar\OpenCart\Signer;

[, $side, $major] = $argv;
$major = (int)$major;
$passed = 0;
$failures = [];

function check(string $name, bool $ok, $detail = null): void {
	global $passed, $failures, $major;

	if ($ok) {
		$passed++;
	} else {
		$failures[] = ['name' => 'OpenCart ' . $major . ': ' . $name, 'detail' => $detail];
	}
}

/** Connects a store the way Pairing::complete() stores it. */
function connect_store(MiniShop $shop, int $storeId, string $api): void {
	$key = LocalKey::load(DIR_STORAGE, true);
	(new Settings(new Db($shop->db, DB_PREFIX)))->set($storeId, 'conn', Connection::toRecord($storeId, ['installationId' => 'inst-' . $storeId, 'connectionId' => 'c' . $storeId, 'workspaceId' => 'w' . $storeId], 'secret-' . $storeId, $key, 'https://shop.example/', $api, $api));
}

/** @return string[] installations a properly signed disconnect arrived for */
function disconnected(array $requests): array {
	$out = [];

	foreach ($requests as $r) {
		$id = $r['path'] === '/api/commerce/connection/disconnect' ? (string)($r['headers']['x-webyar-installation'] ?? '') : '';

		if ($id !== '' && Signer::verify($r['headers'], str_replace('inst-', 'secret-', $id), $id, 'POST', $r['path'], $r['body']) === null) {
			$out[] = $id;
		}
	}

	sort($out);

	return $out;
}

putenv('NO_PROXY=127.0.0.1'); // the loopback server is never behind a proxy
$dir = '';
$webyar = null;

try {
	$dir = mini_opencart($side, $major, $side === 'admin' ? ['HTTP_CATALOG' => 'http://shop.example/', 'HTTPS_CATALOG' => 'https://shop.example/'] : []);
	$webyar = new MiniWebYar($dir);
	define('WEBYAR_API_URL', $webyar->url);
	define('WEBYAR_APP_URL', $webyar->url);
	require __DIR__ . '/wrappers-' . $side . '.php';
} catch (\Throwable $e) {
	check('the controllers run', false, get_class($e) . ': ' . $e->getMessage() . ' at ' . basename($e->getFile()) . ':' . $e->getLine());
} finally {
	if ($webyar) {
		$webyar->stop();
	}

	if ($dir !== '') {
		mini_remove($dir);
	}
}

echo json_encode(['passed' => $passed, 'failures' => $failures], JSON_UNESCAPED_UNICODE), "\n";
