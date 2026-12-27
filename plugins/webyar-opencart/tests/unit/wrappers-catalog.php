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

// ── the chat's cart: told to the page only once the owner turned it on ──
$product = function (array $config, array $get) use ($shop): string {
	$controller = $shop->request();
	$shop->registry->get('request')->get = $get;

	foreach ($config + ['config_url' => 'https://shop.example/'] as $name => $value) {
		$shop->registry->get('config')->set($name, $value);
	}

	$route = 'common/footer';
	$data = [];
	$output = '<html><body></body></html>';
	$controller->injectWidget($route, $data, $output);

	return $output;
};
$here = ['route' => 'product/product', 'product_id' => '42'];
$html = $product([], $here);
check('a product page says which product, and no cart until it is turned on', strpos($html, "'data-commerce-product',\"42\"") !== false && strpos($html, 'commerce-cart-url') === false, $html);
$html = str_replace(['\\/', '\\u0026'], ['/', '&'], $product(['module_webyar_cart' => '1'], $here));
$url = 'https://shop.example/index.php?route=' . ($major === 4 ? 'extension/webyar/module/webyar.cart&language=en-gb' : 'extension/module/webyar/cart');
check('turned on: the page has the address of the cart', strpos($html, '"' . $url . '"') !== false, $html);
$html = $product(['module_webyar_cart' => '1'], ['route' => 'product/category', 'product_id' => '42']);
check('another page names no product', strpos($html, 'commerce-product') === false && strpos($html, 'commerce-cart-url') !== false);
$html = $product([], ['product_id' => '"><b>42'] + $here);
check('an address with something else for a product names none', strpos($html, 'commerce-product') === false && strpos($html, '<b>') === false);

$answer = function (array $config) use ($shop): array {
	$controller = $shop->request();

	foreach ($config as $name => $value) {
		$shop->registry->get('config')->set($name, $value);
	}

	$_SERVER = ['REQUEST_METHOD' => 'POST'] + $_SERVER;
	$controller->cart();

	return [$shop->json(), array_column(array_column($shop->registry->get('response')->calls, 1), 0)];
};
[$body, $headers] = $answer(['config_url' => 'https://shop.example/shop/', 'module_webyar_cart' => '1']);
check('the cart endpoint answers JSON that nothing may keep', $body === ['ok' => false, 'code' => 'not_allowed'] && in_array('Cache-Control: no-store, private', $headers, true) && array_search('Cache-Control: no-store, private', $headers, true) > array_search('Cache-Control: no-store', $headers, true), [$body, $headers]);

if ($major === 4) {
	check('and that no other site may read, whatever OpenCart 4 says of its pages', in_array('Access-Control-Allow-Origin: https://shop.example', $headers, true), $headers);
}
