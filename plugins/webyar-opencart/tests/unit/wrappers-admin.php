<?php
/** The settings page's controller (see wrappers.php, which sets the scene). */

use WebYar\OpenCart\Db;
use WebYar\OpenCart\Settings;

$settingsOf = fn (MiniShop $shop) => new Settings(new Db($shop->db, DB_PREFIX));
$second = ['store_id' => 1, 'name' => 'Second', 'url' => 'https://second.example/', 'ssl' => ''];

// ── uninstall tells Web Yar about every connected store ─────────────
$shop = new MiniShop([$second]);
$shop->request()->install();
connect_store($shop, 0, $webyar->url);
connect_store($shop, 1, $webyar->url);
$webyar->requests();
$shop->uninstallModule('webyar');
$told = disconnected($webyar->requests());
check('uninstall disconnects every store, although OpenCart deletes the module\'s settings first', $told === ['inst-0', 'inst-1'], $told);
check('uninstall leaves no setting row and no key file', $shop->db->settings === [] && !is_dir(DIR_STORAGE . 'webyar'), $shop->db->settings);

// A shop connected by an earlier version: its record sits under the module's own code.
$earlier = function (MiniShop $shop) use ($webyar): void {
	$shop->request()->install();
	connect_store($shop, 0, $webyar->url);
	connect_store($shop, 1, $webyar->url);

	foreach ($shop->db->settings as $i => $row) {
		$shop->db->settings[$i]['code'] = 'module_webyar';
	}

	(new Settings(new Db($shop->db, DB_PREFIX)))->set(0, 'schema', ['version' => VERSION, 'connector' => '1.0.0']);
};
$shop = new MiniShop([$second]);
$earlier($shop);
$before = $settingsOf($shop)->allConnections();
$shop->request()->index();
check('opening the page after an update keeps the connections', count($before) === 2 && $settingsOf($shop)->allConnections() == $before && $shop->db->configFor(1)['module_webyar_conn'] === $before[1]);
$webyar->requests();
$shop->uninstallModule('webyar');
$told = disconnected($webyar->requests());
check('a shop connected by an earlier version disconnects every store too', $told === ['inst-0', 'inst-1'], $told);

$shop = new MiniShop([$second]);
$earlier($shop);
$webyar->requests();
$shop->uninstallModule('webyar');
$told = disconnected($webyar->requests());
check('updated but the page never opened: the default store is still disconnected', $told === ['inst-0'], $told);

// The Disconnect button, and one record per store whatever wrote it.
$shop = new MiniShop([$second]);
$earlier($shop);
connect_store($shop, 0, $webyar->url);
check('reconnecting replaces the earlier record', count(array_filter($shop->db->settings, fn ($r) => $r['key'] === 'module_webyar_conn' && $r['store_id'] === 0)) === 1);
$webyar->requests();
$shop->request(0, ['store_id' => '1'])->disconnect();
$told = disconnected($webyar->requests());
check('Disconnect ends one store only', $told === ['inst-1'] && array_keys($settingsOf($shop)->allConnections()) === [0], $told);

// ── the address a store connects by ─────────────────────────────────
// admin/config.php of the stand-in shop: HTTP_CATALOG is http, HTTPS_CATALOG https.
$shop = new MiniShop([
	['store_id' => 1, 'name' => 'Split', 'url' => 'http://split.example/', 'ssl' => 'https://split.example/shop/'],
	['store_id' => 2, 'name' => 'Plain', 'url' => 'http://plain.example/', 'ssl' => ''],
	['store_id' => 3, 'name' => 'Secure', 'url' => 'https://secure.example/', 'ssl' => 'https://www.secure.example/'],
]);
$shop->request()->install();
$shop->request()->index();
$urls = array_column($shop->view['stores'], 'url');
$https = array_column($shop->view['stores'], 'https');
$webyar->requests();
$shop->request(0, ['store_id' => '0'])->connect();
$first = $shop->json();
$register = json_decode((string)($webyar->requests()[0]['body'] ?? ''), true);
$shop->request(0, ['store_id' => '2'])->connect();
$plain = $shop->json();

if ($major === 3) {
	check('a store with a separate https address is shown by it', $urls === ['https://shop.example/', 'https://split.example/shop/', 'http://plain.example/', 'https://secure.example/'] && $https === [true, true, false, true], $urls);
	check('and connects by it', isset($first['redirect']) && $register['storeUrl'] === 'https://shop.example/' && $register['storeOrigin'] === 'https://shop.example' && strpos($register['redirectUri'], 'https://shop.example/index.php?route=') === 0, [$first, $register]);
} else {
	check('4.1 has one address per store', $urls === ['http://shop.example/', 'http://split.example/', 'http://plain.example/', 'https://secure.example/'] && $https === [false, false, false, true], $urls);
	check('and an http one cannot connect', isset($first['error']) && $register === null, $first);
}

check('a store without any https address is asked for one', isset($plain['error']) && !isset($plain['redirect']) && $webyar->requests() === [], $plain);
