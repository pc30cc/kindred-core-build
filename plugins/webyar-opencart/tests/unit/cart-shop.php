<?php
/**
 * The chat's cart from opening a product to the line in the cart, on a shop
 * that is only in memory: what a visitor cannot do, and what is never said to
 * be added. Included by run.php after cart.php, whose authorization vector it
 * uses.
 *
 * MemoryShop answers in the place of OpenCart's own objects: the product
 * model, the option lists, the session, and the cart class over its table,
 * whose prices and stock it works out in OpenCart's way, in small. The real
 * versions are tests/integration/cart_checks.py.
 */
use WebYar\OpenCart\Cart;
use WebYar\OpenCart\CartLedger;
use WebYar\OpenCart\Connection;
use WebYar\OpenCart\Crypto;

/** The cart table, the used keys (FakeLedgerDb) and the lock MySQL gives. */
final class MemoryDb {
	/** @var array<int,array<string,string>> */
	public array $cart = [];
	public FakeLedgerDb $keys;
	/** Another tab of the same visitor holds the lock. */
	public bool $busy = false;
	/** @var string[] the locks that are held now */
	public array $held = [];
	/** Was a line written without one? */
	public bool $unlocked = false;
	/** @var callable|null what a broken shop makes of a line it is given: another one, none, or an error */
	public $write = null;

	public function __construct() {
		$this->keys = new FakeLedgerDb();
	}

	public function escape($value) {
		return addslashes((string)$value);
	}

	public function countAffected() {
		return $this->keys->affected;
	}

	public function query($sql) {
		if (strpos($sql, '`oc_' . CartLedger::TABLE . '`') !== false) {
			return $this->keys->query($sql);
		}

		if (preg_match("/^SELECT (GET|RELEASE)_LOCK\\('([^']+)'/", $sql, $m)) {
			$this->held = $m[1] === 'GET' && !$this->busy ? [...$this->held, $m[2]] : array_values(array_diff($this->held, [$m[2]]));

			return (object)['num_rows' => 1, 'row' => ['held' => $this->busy ? '0' : '1'], 'rows' => []];
		}

		[$head, $where] = array_pad(explode(' WHERE ', $sql, 2), 2, '');
		$asked = self::pairs($where);
		$rows = array_filter($this->cart, fn ($row) => array_replace($row, $asked) === $row);

		if (strpos($sql, 'SELECT') === 0) {
			return (object)['num_rows' => count($rows), 'row' => reset($rows) ?: [], 'rows' => array_values($rows)];
		}

		$this->unlocked = $this->unlocked || !$this->held;
		$next = count($this->cart) + 1;

		foreach (strpos($sql, 'INSERT') === 0 ? [$next => ['cart_id' => (string)$next]] : $rows as $id => $row) {
			$row = array_replace($row, self::pairs($head));
			$row = $this->write ? ($this->write)($row) : $row;

			if ($row) {
				$this->cart[$id] = $row;
			}
		}

		return true;
	}

	/** `column` = 'value' → column => value */
	private static function pairs(string $sql): array {
		preg_match_all("/`(\\w+)` = '((?:[^'\\\\]|\\\\.)*)'/s", $sql, $m);

		return array_combine($m[1], array_map('stripslashes', $m[2]));
	}
}

/** What the extension uses of OpenCart's cart class: a new object reads the table anew. */
final class MemoryCart {
	private $db;
	private $registry;

	public function __construct($registry) {
		$this->registry = $registry;
		$this->db = $registry->get('db');
	}

	public function getProducts() {
		$shop = $this->registry->get('shop');
		$rows = $this->db->query('SELECT * FROM `oc_cart` WHERE ' . $this->mine(' AND '))->rows;
		$lines = [];

		foreach ($rows as $row) {
			$product = $shop->products[(int)$row['product_id']];
			$price = $product['special'] ?: $product['price'];
			$all = array_sum(array_map(fn ($other) => $other['product_id'] === $row['product_id'] ? (int)$other['quantity'] : 0, $rows));
			$enough = $all <= $product['quantity'] && !$shop->short;
			$option = [];

			foreach ((array)json_decode($row['option'], true) as $id => $chosen) {
				foreach ((array)$chosen as $one) {
					$value = $shop->value((int)$row['product_id'], (string)$id, (string)$one);
					$price += ($value['price_prefix'] ?? '+') === '-' ? -$value['price'] : ($value['price'] ?? 0);
					$enough = $enough && (!($value['subtract'] ?? false) || (int)$row['quantity'] <= $value['quantity']);
					$option[] = ['product_option_id' => (string)$id, 'product_option_value_id' => $value['product_option_value_id'] ?? 0];
				}
			}

			$lines[] = ['cart_id' => $row['cart_id'], 'product_id' => $row['product_id'], 'quantity' => $row['quantity'], 'option' => $option, 'price' => $price]
				+ ($shop->major === 4 ? ['stock' => $product['quantity'], 'stock_status' => $enough] : ['stock' => $enough]);
		}

		return $lines;
	}

	public function add($productId, $quantity = 1, $option = []) {
		$line = "`product_id` = '" . (int)$productId . "' AND `option` = '" . $this->db->escape(json_encode($option)) . "'";
		$had = $this->db->query('SELECT * FROM `oc_cart` WHERE ' . $this->mine(' AND ') . ' AND ' . $line)->rows;
		$this->db->query($had
			? "UPDATE `oc_cart` SET `quantity` = '" . ($had[0]['quantity'] + $quantity) . "' WHERE `cart_id` = '" . $had[0]['cart_id'] . "'"
			: 'INSERT INTO `oc_cart` SET ' . $this->mine(', ') . ', ' . str_replace(' AND ', ', ', $line) . ", `quantity` = '" . (int)$quantity . "'");
	}

	public function countProducts() {
		return array_sum(array_column($this->getProducts(), 'quantity'));
	}

	private function mine(string $and): string {
		return "`session_id` = '" . $this->registry->get('session')->getId() . "'" . $and . "`customer_id` = '" . (int)$this->registry->get('customer')->getId() . "'";
	}
}

/** A shop with a shoe (black or white, 42 or 43 of which 43 is sold out, two extras) and a cap, and one visitor of it. */
final class MemoryShop {
	public const SHOE = 42;
	public const CAP = 43;
	public const BLACK42 = ['7' => '70', '8' => '80'];

	/** The version whose cart lines it has. */
	public int $major = 4;
	/** Its cart class says of every line that there is not enough. */
	public bool $short = false;
	public array $products;
	public MemoryDb $db;
	public FakePlatform $platform;
	public ?Connection $conn;
	/** @var string[] what it wrote in its log */
	public array $log = [];
	public MiniObject $session;
	private int $customer = 0;
	private string $token = '';
	private array $vector;
	private string $key;

	public function __construct(array $vector) {
		$payload = $vector['valid'][0]['payload'];
		$this->vector = $vector;
		$this->key = Crypto::random(32);
		$this->conn = Connection::fromRecord(Connection::toRecord(0, ['installationId' => $payload['iid'], 'connectionId' => 'c', 'workspaceId' => 'w'], $vector['secret'], $this->key, $payload['org'] . '/', 'https://api.example', 'https://app.example'), $this->key);
		$this->db = new MemoryDb();
		$product = ['name' => '', 'image' => '', 'special' => 0, 'minimum' => 1, 'tax_class_id' => 9, 'master_id' => 0];
		$this->products = [
			self::SHOE => ['product_id' => self::SHOE, 'name' => 'Runner shoe &amp; laces', 'price' => 100.0, 'quantity' => 10] + $product,
			self::CAP  => ['product_id' => self::CAP, 'name' => 'Cap', 'price' => 5.0, 'quantity' => 4] + $product,
		];
		$value = fn (string $id, string $name, int $quantity, float $price = 0.0, string $prefix = '+') => ['product_option_value_id' => $id, 'name' => $name, 'quantity' => $quantity, 'subtract' => 1, 'price' => $price, 'price_prefix' => $prefix];
		$option = fn (string $id, string $name, string $type, int $required, array $values) => ['product_option_id' => $id, 'name' => $name, 'type' => $type, 'required' => $required, 'product_option_value' => $values];
		$this->platform = new FakePlatform();
		$this->platform->tax = 1.2;
		$this->platform->config += ['module_webyar_status' => '1', 'module_webyar_cart' => '1', 'config_url' => $payload['org'] . '/', 'config_currency' => 'USD'];
		$this->platform->options = [self::SHOE => [
			$option('7', 'Colour', 'radio', 1, [$value('70', 'Black', 10), $value('71', 'White', 10, 5.0)]),
			$option('8', 'Size', 'select', 1, [$value('80', '42', 5), $value('81', '43', 0)]),
			$option('9', 'Extras', 'checkbox', 0, [$value('90', 'Box', 10, 2.0), $value('91', 'Card', 10, 1.0, '-')]),
		]];
		$this->session = self::browser('first');
	}

	/** Another visitor of the same shop, or this one once signed in. */
	public function visitor(string $session, int $customer = 0): self {
		$other = clone $this;
		$other->session = self::browser($session);
		$other->customer = $customer;

		return $other;
	}

	private static function browser(string $session): MiniObject {
		return new MiniObject(['getId' => fn () => $session], ['data' => ['shipping_method' => 'flat', 'payment_method' => 'cod', 'coupon' => 'HALF']]);
	}

	/** One request of the widget, from a page of this shop. */
	public function ask(string $op, int $product, array $more = []): array {
		$registry = new MiniRegistry();
		$registry->objects = [
			'db'       => $this->db,
			'shop'     => $this,
			'session'  => $this->session,
			'load'     => new MiniObject(),
			'log'      => new MiniObject(['write' => function ($line) { $this->log[] = $line; }]),
			'customer' => new MiniObject(['getId' => fn () => $this->customer, 'isLogged' => fn () => $this->customer > 0]),
			'model_catalog_product' => new MiniObject(['getProduct' => fn ($id) => $this->products[$id] ?? []]),
		];
		$registry->set('cart', new MemoryCart($registry));
		$server = ['REQUEST_METHOD' => 'POST', 'CONTENT_TYPE' => 'application/json', 'HTTP_HOST' => 'shop.example', 'HTTP_ORIGIN' => 'https://shop.example', 'HTTP_SEC_FETCH_SITE' => 'same-origin'];
		$body = $more + ['op' => $op, 'product_id' => (string)$product, 'authorization' => $this->authorization($product), 'token' => $this->token];

		return (new Cart($registry, $this->platform, 'oc_', $this->key))->handle($server, (string)json_encode($body), $this->conn)[1];
	}

	public function open(int $product = self::SHOE): array {
		$answer = $this->ask('open', $product);
		$this->token = $answer['token'] ?? $this->token;

		return $answer;
	}

	public function quote(array $options = self::BLACK42, int $quantity = 1, int $product = self::SHOE, array $more = []): array {
		return $this->ask('quote', $product, $more + ['options' => (object)$options, 'quantity' => $quantity]);
	}

	public function add(string $quote, string $key, int $product = self::SHOE, array $more = []): array {
		return $this->ask('add', $product, $more + ['quote' => $quote, 'key' => $key]);
	}

	public function state(string $key): array {
		return $this->ask('state', self::SHOE, ['key' => $key]);
	}

	/** Every line there is: whose, what, how many. */
	public function lines(): array {
		return array_map(fn ($row) => [$row['session_id'], (int)$row['product_id'], (int)$row['quantity'], $row['option']], array_values($this->db->cart));
	}

	/** What Web Yar signs for the visitor's browser, now. */
	public function authorization(int $product): string {
		$body = Crypto::base64url((string)json_encode(['pid' => (string)$product, 'iat' => time(), 'exp' => time() + 120] + $this->vector['valid'][0]['payload']));

		return $body . '.' . Crypto::base64url(hash_hmac('sha256', $this->vector['prefix'] . $body, $this->vector['secret'], true));
	}

	/** The quote with something changed in it, signed by the shop's own key. */
	public function signedQuote(string $quote, array $change): string {
		$body = Crypto::base64url((string)json_encode($change + (array)json_decode((string)Crypto::base64urlDecode(explode('.', $quote)[0]), true)));

		return $body . '.' . Crypto::base64url(hash_hmac('sha256', "webyar-cart-quote\n" . $body, $this->key, true));
	}

	/** @return array<string,mixed>|null the value of a product's option; null for one that is written, not chosen */
	public function value(int $product, string $option, string $value): ?array {
		foreach ($this->platform->options[$product] ?? [] as $row) {
			foreach ($row['product_option_id'] === $option ? $row['product_option_value'] : [] as $one) {
				if ($one['product_option_value_id'] === $value) {
					return $one;
				}
			}
		}

		return null;
	}

	public static function key(): string {
		return sprintf('%s-%s-4%s-8%s-%s', ...array_map(fn ($length) => substr(Crypto::random(6), 0, $length), [8, 4, 3, 3, 12]));
	}
}

$refused = fn (array $answer, string $code) => $answer['ok'] === false && $answer['code'] === $code;
$black42 = '{"7":"70","8":"80"}';

// ── a product, a choice, a line ─────────────────────────────────────
$shop = new MemoryShop($vector);
$opened = $shop->open();
check('cart: opened with its options, and what is sold out', $opened['ok'] && $opened['product']['name'] === 'Runner shoe & laces' && $opened['product']['price'] === null
	&& array_map(fn ($o) => [$o['id'], $o['type'], $o['required'], array_column($o['values'], 'available', 'id')], $opened['product']['options'])
	=== [['7', 'choice', true, ['70' => true, '71' => true]], ['8', 'choice', true, ['80' => true, '81' => false]], ['9', 'choices', false, ['90' => true, '91' => true]]], $opened);
$quote = $shop->quote(['9' => ['91', '90'], '7' => '71', '8' => '80'], 2);
check('cart: the price of one choice, with tax', [$quote['ok'], $quote['unit_price']['amount'], $quote['total']['amount'], $quote['stock']] === [true, '127.20', '254.40', 'in_stock'] && array_column($quote['selection'], 'value') === ['White', '42', 'Box, Card'], $quote);
check('cart: asking for a price leaves no line', $shop->lines() === []);
$quote = $shop->quote(MemoryShop::BLACK42, 2);
$key = MemoryShop::key();
$added = $shop->add($quote['quote'], $key);
check('cart: added is the line that was confirmed, in the shop\'s own table', $added['ok'] && $added['added'] === true && $added['cart_quantity'] === 2 && $shop->lines() === [['first', 42, 2, $black42]], [$added, $shop->lines()]);
check('cart: what was chosen for the old cart is asked again, the coupon stays', array_keys($shop->session->data) === ['coupon'] && in_array(['close', []], $shop->session->calls, true), $shop->session->data);

// ── one confirmation, one line ──────────────────────────────────────
$again = $shop->add($quote['quote'], $key);
check('cart: the same key again is the same answer, and nothing more', $again === $added && $shop->lines() === [['first', 42, 2, $black42]], [$again, $shop->lines()]);
$second = $shop->quote();
check('cart: one key is for one quote', $refused($shop->add($second['quote'], $key), 'key_conflict') && $shop->lines() === [['first', 42, 2, $black42]], $shop->lines());
check('cart: what became of a key', $shop->state($key)['state'] === 'done' && $shop->state($key)['cart_quantity'] === 2);
$late = MemoryShop::key();
check('cart: a key asked about first adds nothing, however late its add comes', $shop->state($late) === ['ok' => true, 'state' => 'none'] && $refused($shop->add($second['quote'], $late), 'key_conflict') && $shop->state($late)['state'] === 'none' && $shop->lines() === [['first', 42, 2, $black42]], $shop->lines());
check('cart: a key is one of the widget\'s', $refused($shop->add($second['quote'], 'k'), 'invalid_request') && $refused($shop->state('k'), 'invalid_request'));
$shop->db->busy = true;
$waiting = MemoryShop::key();
check('cart: while another tab writes, nothing', $refused($shop->add($second['quote'], $waiting), 'busy') && $shop->lines() === [['first', 42, 2, $black42]]);
$shop->db->busy = false;
check('cart: and its key is free again', $shop->add($second['quote'], $waiting)['ok'] && $shop->lines() === [['first', 42, 3, $black42]], $shop->lines());
check('cart: no line was written without the lock, and none is kept', !$shop->db->unlocked && $shop->db->held === [], $shop->db->held);

// ── whose cart it is ────────────────────────────────────────────────
$shop = new MemoryShop($vector);
$shop->open();
$quote = $shop->quote();
$key = MemoryShop::key();
$shop->add($quote['quote'], $key);
$mine = $shop->lines();
$other = $shop->visitor('second');
check('cart: another visitor\'s token', $refused($other->quote(), 'session_changed') && $refused($other->add($quote['quote'], MemoryShop::key()), 'session_changed') && $refused($other->state($key), 'session_changed'));
$other->open();
check('cart: another visitor\'s quote', $refused($other->add($quote['quote'], MemoryShop::key()), 'session_changed') && $shop->lines() === $mine, $shop->lines());
$theirs = $other->quote()['quote'];
check('cart: another visitor\'s token with the own quote', $refused($shop->add($theirs, MemoryShop::key()), 'session_changed') && $refused($other->add($theirs, MemoryShop::key(), 42, ['token' => $opened['token']]), 'session_changed') && $shop->lines() === $mine, $shop->lines());
check('cart: another visitor\'s key says nothing and adds nothing', $other->state($key) === ['ok' => true, 'state' => 'none'] && $refused($other->add($theirs, $key), 'key_conflict') && $shop->lines() === $mine, $shop->lines());
$signedIn = $shop->visitor('first', 7);
check('cart: signed in meanwhile, the same browser starts again', $refused($signedIn->quote(), 'session_changed') && $refused($signedIn->add($quote['quote'], MemoryShop::key()), 'session_changed') && $shop->lines() === $mine, $shop->lines());

// ── a price that is not the one that was confirmed ──────────────────
$shop = new MemoryShop($vector);
$shop->open();
$quote = $shop->quote(MemoryShop::BLACK42, 2);
$shop->products[42]['price'] = 110.0;
$key = MemoryShop::key();
$changed = $shop->add($quote['quote'], $key);
check('cart: a price that changed is told and not added', $refused($changed, 'price_changed') && $changed['quote']['unit_price']['amount'] === '132.00' && $changed['quote']['total']['amount'] === '264.00' && $shop->lines() === [], [$changed, $shop->lines()]);
check('cart: the new one is added once it is confirmed, its key was never used up', $shop->add($changed['quote']['quote'], $key)['ok'] && $shop->lines() === [['first', 42, 2, $black42]], $shop->lines());
$quote = $shop->quote();
$shop->platform->currencies = ['EUR' => ['code' => 'EUR', 'value' => 1.0, 'decimal_place' => 2]];
$shop->session->data['currency'] = 'EUR';
check('cart: the same number in another currency is another price', $refused($shop->add($quote['quote'], MemoryShop::key()), 'price_changed') && count($shop->lines()) === 1 && $shop->lines()[0][2] === 2, $shop->lines());
$quote = $shop->quote();
[$body, $signature] = explode('.', $quote['quote']);
$cheap = Crypto::base64url((string)json_encode(['a' => '0.01', 't' => '0.01'] + json_decode((string)Crypto::base64urlDecode($body), true))) . '.' . $signature;
check('cart: a price of the browser\'s own', $refused($shop->add($cheap, MemoryShop::key()), 'expired') && $shop->lines()[0][2] === 2, $shop->lines());
check('cart: a price is held for ten minutes', $refused($shop->add($shop->signedQuote($quote['quote'], ['x' => time() - 1]), MemoryShop::key()), 'expired') && $shop->lines()[0][2] === 2 && $shop->add($shop->signedQuote($quote['quote'], ['x' => time() + 5]), MemoryShop::key())['ok'] && $shop->lines()[0][2] === 3, $shop->lines());

// ── what may be chosen ──────────────────────────────────────────────
$shop = new MemoryShop($vector);
$shop->open();

foreach ([
	'a value that is sold out'         => [['7' => '70', '8' => '81'], 'out_of_stock'],
	'a required option left out'       => [['7' => '70'], 'options_required'],
	'a required option left empty'     => [['7' => '70', '8' => ''], 'options_required'],
	'a value of another option'        => [['7' => '80', '8' => '80'], 'options_invalid'],
	'an option of no kind'             => [MemoryShop::BLACK42 + ['99' => '1'], 'options_invalid'],
	'a list where one is meant'        => [['7' => ['70'], '8' => '80'], 'options_invalid'],
	'the same extra twice'             => [MemoryShop::BLACK42 + ['9' => ['90', '90']], 'options_invalid'],
] as $name => [$options, $code]) {
	check('cart: ' . $name, $refused($shop->quote($options), $code), $shop->quote($options));
}

$quote = $shop->quote();
$shop->platform->options[42][1]['product_option_value'][0]['quantity'] = 0;
check('cart: a value sold out between the price and the confirmation', $refused($shop->add($quote['quote'], MemoryShop::key()), 'out_of_stock') && $shop->lines() === [], $shop->lines());
$shop->platform->options[43] = [['product_option_id' => '5', 'name' => 'Engraving', 'type' => 'text', 'required' => 1, 'product_option_value' => [], 'validation' => '/^[^!]+$/']];
$shop->open(43);
check('cart: words the shop asks for', $refused($shop->quote(['5' => ' '], 1, 43), 'options_required') && $refused($shop->quote(['5' => 'Hey!'], 1, 43), 'options_invalid') && $refused($shop->quote(['5' => str_repeat('a', 501)], 1, 43), 'options_invalid'));
$words = $shop->quote(['5' => ' "Sara" <b> '], 1, 43);
check('cart: words are shown as written, and kept as OpenCart keeps its forms\'', $words['selection'] === [['name' => 'Engraving', 'value' => '"Sara" <b>']] && $shop->add($words['quote'], MemoryShop::key(), 43)['ok'] && json_decode($shop->lines()[0][3], true) === ['5' => '&quot;Sara&quot; &lt;b&gt;'], [$words, $shop->lines()]);
$shop->platform->options[43][0]['type'] = 'file';
check('cart: an option the chat has no field for is for the product\'s page', $refused($shop->open(43), 'unsupported_product') && $refused($shop->quote([], 1, 43), 'unsupported_product'));
$shop->platform->plans = [42];
check('cart: a product sold by plan too', $refused($shop->open(), 'unsupported_product'));
$shop->platform->plans = [];
$shop->products[42]['master_id'] = 41;
check('cart: and a variant', $refused($shop->open(), 'unsupported_product'));
check('cart: a product this shop does not have', $refused($shop->open(44), 'product_not_found') && $refused($shop->quote([], 1, 44), 'product_not_found'));

// ── how many there are ──────────────────────────────────────────────
foreach ([3, 4] as $major) {
	$shop = new MemoryShop($vector);
	$shop->major = $major;
	$shop->open(43);
	check("cart: more than the stock ($major)", $refused($shop->quote([], 5, 43), 'quantity_invalid') && $refused($shop->quote([], 0, 43), 'quantity_invalid') && $shop->quote([], 4, 43)['ok'], $shop->quote([], 5, 43));
	$quote = $shop->quote([], 3, 43);
	$shop->add($quote['quote'], MemoryShop::key(), 43);
	check("cart: what is in the cart already counts ($major)", $refused($shop->quote([], 2, 43), 'quantity_invalid') && $refused($shop->add($quote['quote'], MemoryShop::key(), 43), 'quantity_invalid') && $shop->quote([], 1, 43)['ok'] && $shop->lines() === [['first', 43, 3, '[]']], $shop->lines());
	$quote = $shop->quote([], 1, 43);
	$shop->products[43]['quantity'] = 3;
	check("cart: sold out between the price and the confirmation ($major)", $refused($shop->add($quote['quote'], MemoryShop::key(), 43), 'out_of_stock') && $shop->lines() === [['first', 43, 3, '[]']], $shop->lines());
	$shop->platform->config['config_stock_checkout'] = '1';
	check("cart: a shop that takes orders for more says so ($major)", $shop->quote([], 2, 43)['stock'] === 'backorder' && $shop->quote([], 2, 43)['left'] === null, $shop->quote([], 2, 43));
	$shop->platform->config['config_stock_checkout'] = '0';
	$shop->products[43]['quantity'] = 9;
	$shop->short = true;
	check("cart: a line the shop's own cart calls short ($major)", $refused($shop->quote([], 1, 43), 'quantity_invalid'), $shop->quote([], 1, 43));
}

$shop = new MemoryShop($vector);
$shop->open();
check('cart: five of a size, though there are ten of the shoe', $refused($shop->quote(MemoryShop::BLACK42, 6), 'quantity_invalid') && $shop->quote(MemoryShop::BLACK42, 5)['ok']);
$shop->add($shop->quote(MemoryShop::BLACK42, 4)['quote'], MemoryShop::key());
check('cart: and the other colour is of the same five', $refused($shop->quote(['7' => '71', '8' => '80'], 2), 'quantity_invalid') && $shop->quote(['7' => '71', '8' => '80'], 1)['ok']);
$shop->platform->config['config_stock_checkout'] = '1';
check('cart: a value that is sold out is not on the product\'s page, so a shop that takes orders for more does not sell it either', $refused($shop->quote(['7' => '70', '8' => '81']), 'out_of_stock') && $shop->quote(MemoryShop::BLACK42, 6)['stock'] === 'backorder', $shop->quote(['7' => '70', '8' => '81']));
$shop->platform->config['config_stock_checkout'] = '0';
$shop->products[43]['minimum'] = 3;
check('cart: the shop\'s minimum', $shop->quote([], 2, 43) === ['ok' => false, 'code' => 'quantity_invalid', 'minimum' => 3] && $shop->quote([], 3, 43)['ok'], $shop->quote([], 2, 43));
check('cart: how many are left is told to nobody where the shop does not', $shop->quote([], 5, 43) === ['ok' => false, 'code' => 'quantity_invalid', 'minimum' => 3] && !isset($shop->quote([], 3, 43)['left']), $shop->quote([], 5, 43));
$shop->platform->config['config_stock_display'] = '1';
check('cart: the number left is told where the shop\'s pages tell it', $shop->quote([], 5, 43) === ['ok' => false, 'code' => 'quantity_invalid', 'minimum' => 3, 'maximum' => 4] && $shop->quote([], 3, 43)['left'] === 4, $shop->quote([], 5, 43));

// ── a price that is not shown ───────────────────────────────────────
$shop = new MemoryShop($vector);
$shop->open();
$quote = $shop->quote();
$shop->platform->config['config_customer_price'] = '1';
$hidden = [$shop->open(), $shop->quote(), $shop->add($quote['quote'], MemoryShop::key())];
check('cart: a price only signed-in customers see is told to no guest, by nothing', $hidden === array_fill(0, 3, ['ok' => false, 'code' => 'price_hidden']) && $shop->lines() === [], $hidden);
$customer = $shop->visitor('first', 7);
$customer->open();
check('cart: and to a customer it is', $customer->quote()['unit_price']['amount'] === '120.00' && $customer->add($customer->quote()['quote'], MemoryShop::key())['ok']);

// ── never "added" when it is not known ──────────────────────────────
foreach ([
	'takes fewer than it was given' => [fn ($row) => array_replace($row, ['quantity' => '1']), 1],
	'takes nothing and says nothing' => [fn ($row) => null, 0],
	'breaks'                         => [function ($row) { throw new RuntimeException('secret detail'); }, 0],
] as $name => [$write, $lines]) {
	$shop = new MemoryShop($vector);
	$shop->open();
	$quote = $shop->quote(MemoryShop::BLACK42, 2);
	$key = MemoryShop::key();
	$shop->db->write = $write;
	$unsure = $shop->add($quote['quote'], $key);
	$shop->db->write = null;
	check("cart: a shop that $name: never said to be added, nor not to be", $unsure === ['ok' => false, 'code' => 'busy'] && $shop->state($key)['state'] === 'pending' && isset($shop->state($key)['cart_url']) && count($shop->lines()) === $lines, [$unsure, $shop->state($key), $shop->lines()]);
	check("cart: a shop that $name: the same confirmation adds nothing more", $refused($shop->add($quote['quote'], $key), 'busy') && count($shop->lines()) === $lines && $shop->db->held === [], $shop->lines());
	check("cart: a shop that $name: its log says so, without the detail", count($shop->log) === 1 && strpos($shop->log[0], 'cart add unfinished') !== false && strpos($shop->log[0], 'secret') === false, $shop->log);
}

// ── who lets it, and until when ─────────────────────────────────────
$shop = new MemoryShop($vector);
$shop->open();
$quote = $shop->quote();
$key = MemoryShop::key();
$cap = ['authorization' => $shop->authorization(43)];
$shop->add($quote['quote'], $key);
check('cart: an authorization for another product', $refused($shop->ask('open', 42, $cap), 'not_allowed') && $refused($shop->quote(MemoryShop::BLACK42, 1, 42, $cap), 'not_allowed') && $refused($shop->add($shop->quote()['quote'], MemoryShop::key(), 43), 'not_allowed') && count($shop->lines()) === 1);
$conn = $shop->conn;

foreach ([
	'turned off'           => [['module_webyar_cart' => '0'], $conn],
	'the assistant paused' => [['module_webyar_status' => '0'], $conn],
	'disconnected'         => [[], null],
] as $name => [$config, $now]) {
	$shop->platform->config = $config + ['module_webyar_status' => '1', 'module_webyar_cart' => '1'] + $shop->platform->config;
	$shop->conn = $now;
	$answers = [$shop->open(), $shop->quote(), $shop->add($quote['quote'], MemoryShop::key())];
	check("cart: $name in the middle: nothing more, and what was added stays readable", $answers === array_fill(0, 3, ['ok' => false, 'code' => 'not_allowed']) && $shop->state($key)['state'] === 'done' && $shop->lines() === [['first', 42, 1, $black42]], [$answers, $shop->lines()]);
}
