<?php
/** The settings page's controller (see wrappers.php, which sets the scene). */

use WebYar\OpenCart\Connection;
use WebYar\OpenCart\Db;
use WebYar\OpenCart\I18n;
use WebYar\OpenCart\LocalKey;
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

// ── the widget switch of a store added later ────────────────────────
$third = ['store_id' => 2, 'name' => 'Third', 'url' => 'https://third.example/', 'ssl' => ''];
$pair = function (MiniShop $shop, int $storeId) use ($settingsOf): void {
	$pairing = new WebYar\OpenCart\Pairing($settingsOf($shop), (string)WebYar\OpenCart\LocalKey::load(DIR_STORAGE, true));
	parse_str((string)parse_url($pairing->start($storeId, 'https://second.example/', 'https://second.example/callback'), PHP_URL_QUERY), $query);
	$pairing->complete($query['state'], 'code', $storeId);
};
$switches = function (MiniShop $shop): array {
	$shop->request()->index();

	return array_column($shop->view['stores'], 'widget', 'store_id');
};
// What the storefront of a store runs on: OpenCart's merged config.
$live = fn (MiniShop $shop, int $storeId): int => (int)($shop->db->configFor($storeId)['module_webyar_widget'] ?? 0);
$scene = function () use ($second, $third, $settingsOf, $webyar): MiniShop {
	$shop = new MiniShop([$second, $third]);
	$shop->request()->install();
	connect_store($shop, 0, $webyar->url);
	$settingsOf($shop)->set(0, 'widget', '1');

	return $shop;
};

$shop = $scene();
$pair($shop, 1);
check('a newly connected store starts with its widget off, whatever the default store has', $live($shop, 1) === 0 && $live($shop, 0) === 1 && $switches($shop) === [0 => 1, 1 => 0, 2 => 0], $switches($shop));

$shop = $scene();
$settingsOf($shop)->set(1, 'widget', '1');
$pair($shop, 1);
check('a store that has its own choice keeps it', $live($shop, 1) === 1 && $switches($shop)[1] === 1);

$shop = $scene();
connect_store($shop, 1, $webyar->url);
check('a connected store without a choice of its own shows what its storefront runs on', $live($shop, 1) === 1 && $switches($shop) === [0 => 1, 1 => 1, 2 => 0], $switches($shop));
$pair($shop, 1);
check('reconnecting does not take a running widget away', $live($shop, 1) === 1);

// ── the steps after an OpenCart upgrade ─────────────────────────────
$shop = new MiniShop();
$shop->request()->install();
$registered = function (MiniShop $shop): int {
	$shop->request()->index();

	return count(array_filter($shop->registry->get('model_setting_event')->calls, fn ($call) => $call[0] === 'addEvent'));
};
$before = $registered($shop);
// The flags as the machine endpoint stores them when it notices the upgrade first.
$settingsOf($shop)->set(0, 'schema', ['version' => VERSION, 'detected_at' => time()]);
$after = [$registered($shop), $registered($shop)];
check('the first visit after an upgrade registers the widget again, once', $before === 0 && $after === [1, 0], [$before, $after]);

// ── text the page shows ─────────────────────────────────────────────
// The page writes a message with textContent and escapes a store's name
// itself; OpenCart keeps names already escaped. Each is handed over plain.
$shop = new MiniShop([['name' => 'Tom &amp; Jerry &quot;Toys&quot;'] + $second]);
$shop->request()->install();
$shop->db->settings[] = ['store_id' => 0, 'code' => 'config', 'key' => 'config_name', 'value' => 'A &amp; B', 'serialized' => 0];
$shop->request()->index();
$names = array_column($shop->view['stores'], 'name');
check('a store is shown by the name its owner typed', $names === ['A & B', 'Tom & Jerry "Toys"'], $names);

$t = I18n::strings('en');
$reason = 'The shop\'s address is "taken" & in use';
$webyar->refuse(['/api/commerce/pairing/register' => $reason]);
$shop->request(0, ['store_id' => '1'])->connect();
$webyar->refuse([]);
check('why a connection could not start is plain text', $shop->json() === ['error' => sprintf($t['error_connect'], $reason)], $shop->json());

$closed = 'http://127.0.0.1:1'; // nothing listens here: curl's own message
$settingsOf($shop)->set(1, 'conn', Connection::toRecord(1, ['installationId' => 'inst-1'], 'secret-1', (string)LocalKey::load(DIR_STORAGE, true), 'https://second.example/', $closed, $closed));
$shop->request(0, ['store_id' => '1'])->test();
$error = (string)($shop->json()['error'] ?? '');
check('why a check failed is plain text', strpos($error, '127.0.0.1') !== false && html_entity_decode($error, ENT_QUOTES, 'UTF-8') === $error, $error);

// ── the chat's cart is off until the owner turns it on ──────────────
$shop = new MiniShop();
$shop->request()->install();
$shop->request()->index();
check('installed: the cart is off, and nothing says it was decided', $shop->view['cart'] === 0 && !isset($shop->db->configFor(0)['module_webyar_cart']));
$shop->request(0, ['module_webyar_status' => '1', 'module_webyar_cart' => '1'])->save();
$shop->request()->index();
check('saved on', $shop->view['cart'] === 1);
$shop->request(0, ['module_webyar_status' => '1', 'module_webyar_cart' => '0'])->save();
$shop->request()->index();
check('and off again', $shop->view['cart'] === 0 && $shop->db->configFor(0)['module_webyar_cart'] === '0');

foreach (['en', 'fa', 'tr'] as $language) {
	$words = I18n::strings($language);
	check('the switch has its words: ' . $language, !empty($words['entry_cart']) && strpos($words['help_cart'], $words['button_test']) !== false && strpos($words['help_cart'], '{brand}') === false, $words['help_cart'] ?? null);
}
