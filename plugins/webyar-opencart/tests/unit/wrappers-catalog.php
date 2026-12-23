<?php
/** The storefront's controller (see wrappers.php, which sets the scene). */

/** The page a visitor of `$storeId` gets, after the footer event. */
$page = function (MiniShop $shop, array $config = [], int $storeId = 0, array $server = []): string {
	$controller = $shop->request($storeId, [], $server);

	foreach ($config as $name => $value) {
		$shop->registry->get('config')->set($name, $value);
	}

	$route = 'common/footer';
	$data = [];
	$output = '<html><body></body></html>';
	$controller->injectWidget($route, $data, $output);

	return $output;
};
$contextOf = fn (string $html) => preg_match('#https?:[^"\']*context#', str_replace('\/', '/', $html), $m) ? $m[0] : null;

$shop = new MiniShop();
connect_store($shop, 0, $webyar->url);
$settings = new WebYar\OpenCart\Settings(new WebYar\OpenCart\Db($shop->db, DB_PREFIX));
$settings->set(0, 'status', '1');
$settings->set(0, 'widget', '1');

if ($major === 3) {
	// 3.0 keeps two addresses per store; config_secure says whether the shop links to the https one.
	$split = ['config_url' => 'http://shop.example/', 'config_ssl' => 'https://shop.example/', 'config_secure' => '0'];
	$context = $contextOf($page($shop, $split, 0, ['HTTPS' => '1']));
	check('a page served over https asks its own https address who is signed in', $context === 'https://shop.example/index.php?route=extension/module/webyar/context', $context);
	$context = $contextOf($page($shop, $split));
	check('a page served over http asks the http one', $context === 'http://shop.example/index.php?route=extension/module/webyar/context', $context);
	$context = $contextOf($page($shop, ['config_secure' => '1'] + $split));
	check('a shop that links to https keeps the https one', $context === 'https://shop.example/index.php?route=extension/module/webyar/context', $context);
	$context = $contextOf($page($shop, ['config_url' => 'https://shop.example/', 'config_ssl' => 'http://shop.example/', 'config_secure' => '0'], 0, ['HTTPS' => '1']));
	check('never an http address from a page served over https', $context === 'https://shop.example/index.php?route=extension/module/webyar/context', $context);
} else {
	$context = $contextOf($page($shop, ['config_url' => 'https://shop.example/']));
	check('the page asks its store who is signed in', $context === 'https://shop.example/index.php?route=extension/webyar/module/webyar.context', $context);
}
