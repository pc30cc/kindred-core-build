<?php
/**
 * The chat's cart without a shop: what it lets in, what it remembers, and
 * that a price can be asked without touching a cart. Included by run.php,
 * which has check() and FakePlatform; the shop's own part (prices, stock,
 * the line that is added) is cart-shop.php's, on a shop in memory, and
 * tests/integration/cart_checks.py's, on real installs.
 */
use WebYar\OpenCart\Cart;
use WebYar\OpenCart\CartAuthorization;
use WebYar\OpenCart\CartLedger;
use WebYar\OpenCart\CartProbe;
use WebYar\OpenCart\Connection;
use WebYar\OpenCart\Db;
use WebYar\OpenCart\Settings;
use WebYar\OpenCart\Widget;

// ── the authorization: the vector Web Yar's server signs by ─────────
$vector = json_decode((string)file_get_contents(__DIR__ . '/../fixtures/cart-authorization-vector.json'), true);
$first = $vector['valid'][0];
$may = fn (string $token, int $now, array $change = []) => CartAuthorization::refusal($token, ...array_values(array_replace([
	'secret' => $vector['secret'], 'installation' => $first['payload']['iid'], 'store' => (int)$first['payload']['st'], 'origins' => [$first['payload']['org']], 'product' => $first['payload']['pid'],
], $change)), now: $now);
$then = $first['payload']['iat'];
check('cart authorization: the vector of an OpenCart store holds', $may($first['authorization'], $then + 1) === null);

foreach ($vector['clock'] as $case) {
	check('cart authorization: clock ' . ($case['now'] - $then), $may($first['authorization'], $case['now']) === ($case['accepted'] ? null : 'expired'));
}

foreach ($vector['invalid'] as $case) {
	check('cart authorization: ' . $case['name'], $may($case['authorization'], $then + 1) === 'not_allowed');
}

foreach (['installation' => 'other', 'store' => 1, 'origins' => ['https://other.example'], 'product' => '43', 'secret' => ''] as $what => $value) {
	check('cart authorization: another ' . $what, $may($first['authorization'], $then + 1, [$what => $value]) === 'not_allowed');
}

$longer = WebYar\OpenCart\Crypto::base64url((string)json_encode(['exp' => $then + 3600] + $first['payload']));
$longer .= '.' . WebYar\OpenCart\Crypto::base64url(hash_hmac('sha256', $vector['prefix'] . $longer, $vector['secret'], true));
check('cart authorization: never for longer than two minutes', $may($longer, $then + 1) === 'not_allowed');

// ── the keys that were used ─────────────────────────────────────────
/** The one table of CartLedger, with its primary key. */
final class FakeLedgerDb {
	/** @var array<string,array<string,string>> */
	public array $rows = [];
	public int $affected = 0;

	public function escape($value) { return addslashes((string)$value); }
	public function countAffected() { return $this->affected; }

	public function query($sql) {
		preg_match_all("/`(\w+)` (?:=|<) '?([0-9a-f]+)'?/", $sql, $m);
		$v = array_combine($m[1], $m[2]);

		if (strpos($sql, 'DELETE') === 0) {
			$this->rows = array_filter($this->rows, fn ($row) => isset($v['created_at']) ? $row['created_at'] >= $v['created_at'] : $row['key_hash'] !== $v['key_hash']);
		} elseif (strpos($sql, 'INSERT IGNORE') === 0) {
			$this->affected = isset($this->rows[$v['key_hash']]) ? 0 : 1;
			$this->rows += [$v['key_hash'] => $v];
		} elseif (strpos($sql, 'UPDATE') === 0) {
			$this->rows[$v['key_hash']]['done'] = '1';
		} else {
			$row = $this->rows[$v['key_hash']] ?? null;

			return (object)['num_rows' => $row ? 1 : 0, 'row' => $row ?? [], 'rows' => $row ? [$row] : []];
		}

		return true;
	}
}

$fake = new FakeLedgerDb();
$ledger = new CartLedger(new Db($fake, 'oc_'));
check('cart keys: never used', $ledger->read('k', 's') === null);
check('cart keys: one of two gets it', $ledger->claim('k', 's', 'q') && !$ledger->claim('k', 's', 'q'));
$row = $ledger->read('k', 's');
check('cart keys: running, and which quote it was for', $row['state'] === 'pending' && CartLedger::sameQuote($row, 'q') && !CartLedger::sameQuote($row, 'q2'));
check('cart keys: another session learns nothing of it', $ledger->read('k', 's2') === ['state' => 'other', 'quote' => '']);
check('cart keys: only hashes are kept', strpos(json_encode($fake->rows), '"s"') === false && array_map('strlen', array_values(array_slice(reset($fake->rows), 0, 3))) === [64, 64, 64]);
$fake->rows[hash('sha256', 'k')]['created_at'] = (string)(time() - 61);
check('cart keys: after a minute without an end, unknown', $ledger->read('k', 's')['state'] === 'unknown');
$ledger->done('k');
check('cart keys: done stays done', $ledger->read('k', 's')['state'] === 'done');
$ledger->release('k');
check('cart keys: a refused one is free again', $ledger->read('k', 's') === null && $ledger->claim('k', 's', 'q2'));
$fake->rows[hash('sha256', 'k')]['created_at'] = (string)(time() - 86401);
$ledger->claim('later', 's', 'q');
$ledger->withdraw('late', 's');
check('cart keys: one asked about first is taken: its add finds it so', $ledger->read('late', 's')['state'] === 'withdrawn' && !$ledger->claim('late', 's', 'q'));
$ledger->withdraw('later', 's');
check('cart keys: one an add came with is not withdrawn', $ledger->read('later', 's')['state'] === 'pending');
unset($fake->rows[hash('sha256', 'late')]);
check('cart keys: gone after a day', array_keys($fake->rows) === [hash('sha256', 'later')]);

// ── a price asked without touching the cart ─────────────────────────
final class FakeCartDb {
	public array $log = [];
	public array $rows = [];

	public function escape($value) { return addslashes((string)$value); }

	public function query($sql) {
		$this->log[] = $sql;

		return (object)['num_rows' => count($this->rows), 'row' => $this->rows[0] ?? [], 'rows' => $this->rows];
	}
}

/** What CartProbe needs of OpenCart's cart class. */
final class FakeCart {
	private $db;

	public function __construct($registry) {
		$this->db = $registry->get('db');
		$this->db->query('DELETE FROM oc_cart WHERE customer_id = 0');
	}

	public function getProducts() {
		return $this->db->query("SELECT * FROM `oc_cart` WHERE `session_id` = 's'")->rows;
	}
}

$db = new FakeCartDb();
$registry = new MiniRegistry();
$registry->set('db', $db);
$registry->set('cart', new FakeCart($registry));
$db->log = [];
$line = CartProbe::line($registry, 'oc_', 42, 2, ['7' => '9']);
check('cart price: an empty cart gets the line', $line['product_id'] === '42' && $line['quantity'] === '2' && $line['option'] === '{"7":"9"}', $line);
$db->rows = [['cart_id' => '5', 'product_id' => '42', 'quantity' => '3', 'option' => '{"7":"8"}'], ['cart_id' => '6', 'product_id' => '42', 'quantity' => '3', 'option' => '{"7":"9"}']];
$line = CartProbe::line($registry, 'oc_', 42, 2, ['7' => '9']);
check('cart price: the same choice is one line', $line['cart_id'] === '6' && $line['quantity'] === 5, $line);
check('cart price: nothing that writes reached the database', array_filter($db->log, fn ($sql) => strpos($sql, 'SELECT') !== 0) === [] && $registry->get('db') === $db, $db->log);

// ── the door ────────────────────────────────────────────────────────
$registry->set('session', new MiniObject(['getId' => fn () => 'sid'], ['data' => []]));
$registry->set('customer', new MiniObject(['getId' => fn () => 0]));
$platform = new FakePlatform();
$platform->config += ['module_webyar_status' => '1', 'module_webyar_cart' => '1', 'config_url' => $first['payload']['org'] . '/'];
$cart = new Cart($registry, $platform, 'oc_', str_repeat('k', 32));
$door = fn (array $server = [], string $body = '{"op":"open"}', ?Connection $conn = null) => $cart->handle($server + ['REQUEST_METHOD' => 'POST', 'CONTENT_TYPE' => 'application/json', 'HTTP_HOST' => 'shop.example', 'HTTP_ORIGIN' => 'https://shop.example', 'HTTP_SEC_FETCH_SITE' => 'same-origin'], $body, $conn);
$status = fn (array $answer) => $answer[0] . ' ' . ($answer[1]['code'] ?? '');

foreach ([
	'a GET'                             => [['REQUEST_METHOD' => 'GET'], '405 invalid_request'],
	'another site'                      => [['HTTP_ORIGIN' => 'https://evil.example'], '403 not_allowed'],
	'another port of this host'         => [['HTTP_ORIGIN' => 'https://shop.example:8443'], '403 not_allowed'],
	'a page the browser calls foreign'  => [['HTTP_SEC_FETCH_SITE' => 'cross-site'], '403 not_allowed'],
	'a subdomain'                       => [['HTTP_SEC_FETCH_SITE' => 'same-site'], '403 not_allowed'],
	'neither header'                    => [['HTTP_ORIGIN' => '', 'HTTP_SEC_FETCH_SITE' => ''], '403 not_allowed'],
	'an opaque origin'                  => [['HTTP_ORIGIN' => 'null', 'HTTP_SEC_FETCH_SITE' => ''], '403 not_allowed'],
	'a form'                            => [['CONTENT_TYPE' => 'text/plain'], '400 invalid_request'],
] as $name => [$server, $expected]) {
	check('cart door: ' . $name, $status($door($server)) === $expected, $door($server));
}

foreach (['no JSON' => 'x', 'no operation' => '{}', 'an operation of no kind' => '{"op":"pay"}', 'too much' => '{"op":"open","x":"' . str_repeat('a', Cart::MAX_BODY_BYTES) . '"}'] as $name => $body) {
	check('cart door: ' . $name, $status($door([], $body)) === '400 invalid_request');
}

check('cart door: a shop that is not connected', $status($door()) === '403 not_allowed');
$key = WebYar\OpenCart\Crypto::random(32);
$conn = Connection::fromRecord(Connection::toRecord(0, ['installationId' => $first['payload']['iid'], 'connectionId' => 'c', 'workspaceId' => 'w'], $vector['secret'], $key, 'https://shop.example/', 'https://api.example', 'https://app.example'), $key);
$open = (string)json_encode(['op' => 'open', 'product_id' => '42', 'authorization' => $first['authorization']]);
check('cart door: an authorization of another day', $status($door([], $open, $conn)) === '200 expired', $door([], $open, $conn));
$platform->config['module_webyar_cart'] = '0';
check('cart door: turned off', $status($door([], $open, $conn)) === '403 not_allowed');
$platform->config = ['module_webyar_status' => '0', 'module_webyar_cart' => '1'] + $platform->config;
check('cart door: the assistant is off', $status($door([], $open, $conn)) === '403 not_allowed');
check('cart: off where nobody turned it on', !Cart::isOn([new FakePlatform(), 'config']));

// ── what Web Yar and the page are told ──────────────────────────────
foreach ([[['module_webyar_cart' => '1'], ['webyar_cart_key'], true], [['module_webyar_cart' => '1'], [], false], [[], ['webyar_cart_key'], false], [['module_webyar_cart' => '0'], ['webyar_cart_key'], false]] as [$config, $tables, $expected]) {
	$answer = $ask(new FakeStoreDb($tables), 'health', [], ['module_webyar_status' => '1'] + $config);
	check('cart.v1 is told only when it is on and has its table', in_array('cart.v1', $answer['body']['capabilities'], true) === $expected, [$config, $tables]);
}

$record = ['workspace_id' => 'ws', 'api_base' => 'https://api.example', 'app_base' => 'https://app.example', 'connection_id' => 'c1'];
$plain = Widget::snippet($record, 'https://shop.example/c');
check('the page: no product, no cart unless there is one', strpos($plain, 'commerce-product') === false && strpos($plain, 'commerce-cart-url') === false);
$both = Widget::snippet($record, 'https://shop.example/c', 'https://shop.example/x?a=</script>', 42);
check('the page: both, escaped', strpos($both, "'data-commerce-product',\"42\"") !== false && strpos($both, 'commerce-cart-url') !== false && substr_count($both, '</script>') === 1, $both);
