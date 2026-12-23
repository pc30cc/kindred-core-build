<?php
/**
 * Signed calls to the machine endpoint, answered from a stand-in store
 * database: what a request leaves out follows OpenCart's own settings, and
 * its SQL follows the OpenCart version that is running. Included by run.php,
 * which has check() and FakePlatform.
 */
require_once __DIR__ . '/opencart.php';

use WebYar\OpenCart\Api;
use WebYar\OpenCart\Connection;
use WebYar\OpenCart\Crypto;
use WebYar\OpenCart\Db;
use WebYar\OpenCart\Protocol;
use WebYar\OpenCart\Settings;
use WebYar\OpenCart\Signer;

/** One product with one approved review; every other statement finds no rows. */
final class FakeStoreDb {
	public MiniDb $settings;
	/** @var string[] the optional tables and columns this shop has: `table` or `table.column` */
	public array $has = [];
	/** @var string[] */
	public array $log = [];

	public function __construct(array $has = []) {
		$this->settings = new MiniDb();
		$this->has = $has;
	}

	public function escape($value) {
		return addslashes((string)$value);
	}

	public function countAffected() {
		return 1;
	}

	public function query($sql) {
		$this->log[] = $sql;

		if (preg_match("/FROM information_schema\\.\\w+ .*TABLE_NAME = 'oc_(\\w+)'(?: AND COLUMN_NAME = '(\\w+)')?/", $sql, $m)) {
			return self::result(in_array($m[1] . (isset($m[2]) ? '.' . $m[2] : ''), $this->has, true) ? [['1' => 1]] : []);
		}

		if (strpos($sql, '`oc_setting`') !== false) {
			return $this->settings->query($sql);
		}

		foreach (['`p`.`sku`' => 'product.sku', '`oc_product_code`' => 'product_code'] as $name => $needed) {
			if (strpos($sql, $name) !== false && !in_array($needed, $this->has, true)) {
				throw new \RuntimeException('Unknown column or table: ' . $needed);
			}
		}

		if (strpos($sql, 'FROM `oc_product_to_store`') !== false) {
			$read = strpos($sql, '`oc_review`') !== false;

			return self::result([[
				'product_id' => '42', 'model' => 'M1', 'image' => '', 'quantity' => '3', 'price' => '10.0000', 'tax_class_id' => '0', 'minimum' => '1', 'name' => 'Jacket', 'manufacturer' => null, 'stock_status' => null,
				'discount' => null, 'special' => null, 'special_end' => null, 'option_count' => '0', 'description' => '', 'rating' => $read ? '4.5000' : null, 'reviews' => $read ? '2' : null, 'review_count' => $read ? '2' : null,
			]]);
		}

		if (strpos($sql, 'FROM `oc_review`') !== false) {
			return self::result([['author' => 'Sara', 'rating' => '5', 'text' => 'Warm', 'date_added' => '2026-07-01 10:00:00']]);
		}

		return self::result([]);
	}

	private static function result(array $rows): object {
		return (object)['num_rows' => count($rows), 'row' => $rows[0] ?? [], 'rows' => $rows];
	}
}

/** @return array{status:int,body:array<string,mixed>} the endpoint's answer to one signed call for store 0 */
$ask = function (FakeStoreDb $db, string $op, array $input = [], array $config = []): array {
	static $key = null;
	$key = $key ?? Crypto::random(32);
	$body = (string)json_encode(['store_id' => '0'] + $input);
	$platform = new FakePlatform();
	$platform->config = $config + $db->settings->configFor(0) + [
		'config_language'    => 'en-gb',
		'config_currency'    => 'USD',
		'config_review_status' => '1',
		'module_webyar_status' => '1',
		'module_webyar_conn' => Connection::toRecord(0, ['installationId' => 'inst-api', 'connectionId' => 'c', 'workspaceId' => 'w'], 'install-secret', $key, 'https://shop.example/', 'https://app', 'https://app'),
	];
	$oc = new Db($db, 'oc_');
	$api = new Api($oc, $platform, new Settings($oc), $key, (array)($platform->config['module_webyar_schema'] ?? []));

	return $api->handle('POST', $op, array_change_key_case(Signer::headers('install-secret', 'inst-api', 'POST', Protocol::canonicalPath($op), $body)), $body);
};

// ── reviews follow OpenCart's own "Allow Reviews" ─────────────────────
$db = new FakeStoreDb();
$answer = $ask($db, 'products/reviews', ['product_id' => 42]);
check('approved reviews are read while the shop shows reviews', $answer['status'] === 200 && $answer['body']['review_count'] === 2 && $answer['body']['reviews'] === [['author' => 'Sara', 'rating' => 5, 'text' => 'Warm', 'date' => '2026-07-01']], $answer);
$product = $ask($db, 'products/search')['body']['products'][0] ?? null;
check('and a product comes with its rating', $product !== null && $product['rating'] === 4.5 && $product['review_count'] === 2, $product);

$db = new FakeStoreDb();
$off = ['config_review_status' => '0'];
$answer = $ask($db, 'products/reviews', ['product_id' => 42], $off);
check('reviews are refused when the shop has turned them off', $answer['status'] === 403 && $answer['body']['error'] === 'disabled_by_store', $answer);

foreach (['products/search' => [], 'products/get' => ['ids' => [42]]] as $op => $input) {
	$product = $ask($db, $op, $input, $off)['body']['products'][0] ?? null;
	check("$op: neither a rating nor a number of reviews then", $product !== null && $product['rating'] === null && $product['review_count'] === null, $product);
}

$answer = $ask($db, 'products/search', ['sort' => 'rating'], $off);
check('sorting by rating is reported as not supported then', $answer['status'] === 200 && $answer['body']['unsupported_filters'] === ['sort:reviews_turned_off'], $answer);
check('and the review table is not read at all', array_filter($db->log, fn ($sql) => strpos($sql, 'oc_review`') !== false) === []);

// ── the schema flags follow the OpenCart that is running ──────────────
// Installed on 4.1.0.0 (SKU in `product`), upgraded to 4.1.0.4 (`product_code`); FakePlatform runs 4.1.0.4.
$db = new FakeStoreDb(['product_code', 'return', 'product_discount.special']);
$settings = new Settings(new Db($db, 'oc_'));
$settings->set(0, 'schema', ['version' => '4.1.0.0', 'product_sku' => true, 'product_code' => false, 'connector' => Protocol::CONNECTOR_VERSION]);
$answer = $ask($db, 'products/search', ['terms' => ['ABC1']]);
$search = array_values(array_filter($db->log, fn ($sql) => strpos($sql, 'FROM `oc_product_to_store`') !== false));
check('after an OpenCart upgrade a code is looked up where the new version keeps it', $answer['status'] === 200 && strpos($search[0] ?? '', '`oc_product_code`') !== false, $answer);
$stored = $settings->get(0, 'schema');
check('the new flags are stored, and the settings page still has its own upgrade steps to do', $stored['version'] === '4.1.0.4' && $stored['product_code'] === true && $stored['product_sku'] === false && !isset($stored['connector']), $stored);
$db->log = [];
$answer = $ask($db, 'health');
$checks = fn () => count(array_filter($db->log, fn ($sql) => strpos($sql, 'information_schema') !== false));
check('the next call reads the stored flags', in_array('returns.read', $answer['body']['capabilities'], true) && $checks() === 0, $checks());

// The files of an upgrade are in place before its tables are changed.
$db = new FakeStoreDb(['product.sku']);
$settings = new Settings(new Db($db, 'oc_'));
$ask($db, 'products/search', ['terms' => ['ABC1']]);
$db->has = ['product_code'];
$settings->set(0, 'schema', ['detected_at' => time() - 3600] + (array)$settings->get(0, 'schema'));
$answer = $ask($db, 'products/search', ['terms' => ['ABC1']]);
check('flags read in the middle of an upgrade do not stay', $answer['status'] === 200 && $settings->get(0, 'schema')['product_code'] === true, $answer);

$db = new FakeStoreDb(['product_code']);
$settings = new Settings(new Db($db, 'oc_'));
$settings->set(0, 'schema', ['version' => '4.1.0.4', 'product_code' => true, 'connector' => Protocol::CONNECTOR_VERSION]);
$db->log = [];
$ask($db, 'products/search', ['terms' => ['ABC1']]);
check('a shop that was not upgraded is not checked again', $checks() === 0, $checks());

// ── connection records of 1.1.3 sat under the module's own code ───────
$db = new FakeStoreDb();
$db->settings->settings[] = ['store_id' => 1, 'code' => 'module_webyar', 'key' => 'module_webyar_conn', 'value' => '{"store_id":1,"installation_id":"inst-1"}', 'serialized' => 1];
$ask($db, 'health');
$record = array_values(array_filter($db->settings->settings, fn ($row) => $row['key'] === 'module_webyar_conn'));
check('a store that updated itself keeps every record where a module uninstall leaves it', count($record) === 1 && $record[0]['code'] === 'webyar_connection' && (new Settings(new Db($db, 'oc_')))->allConnections() === [1 => ['store_id' => 1, 'installation_id' => 'inst-1']], $record);
$db->log = [];
$ask($db, 'health');
check('and moves them once', array_filter($db->log, fn ($sql) => strpos($sql, 'UPDATE `oc_setting`') === 0) === []);
