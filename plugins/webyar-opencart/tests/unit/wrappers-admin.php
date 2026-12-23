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
