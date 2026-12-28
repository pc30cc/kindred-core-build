<?php
namespace WebYar\OpenCart;

/**
 * The visitor's own OpenCart cart, for the chat on this shop's pages: one
 * same-origin endpoint (the catalog controller's `cart` method), four
 * operations.
 *
 * Everything about a product is the running shop's answer for THIS visitor at
 * this moment: its own product model for the options, its own cart class for
 * the price (CartProbe), its own tax, currency and stock settings. Nothing is
 * taken from the browser but the choice and the quantity, and nothing is
 * written but one line of the cart: no order, no coupon, no other line.
 *
 * Off until the owner turns it on, and closed while the shop is not connected.
 * What became of an addition that was already made stays readable.
 */
final class Cart {
	public const MAX_BODY_BYTES = 16384;
	private const QUOTE_LIFE = 600;
	private const LOCK_WAIT = 5;
	private const MAX_QUANTITY = 9999;
	private const MAX_OPTIONS = 20;
	private const MAX_VALUES = 200;
	private const MAX_TEXT = 500;
	private const STATUS = ['invalid_request' => 400, 'not_allowed' => 403];

	/** OpenCart's option types and what they are in the chat; every other type is chosen on the product's page. */
	private const TYPES = ['select' => 'choice', 'radio' => 'choice', 'checkbox' => 'choices', 'text' => 'text', 'textarea' => 'text'];

	private Db $db;
	private Platform $platform;
	/** @var object OpenCart's registry */
	private $registry;
	private CartLedger $ledger;
	private string $localKey;
	private string $prefix;

	/** From the shop's own add to the marked key: a failure in between leaves the outcome open. */
	private bool $writing = false;

	public function __construct(object $registry, Platform $platform, string $prefix, string $localKey) {
		$this->registry = $registry;
		$this->platform = $platform;
		$this->prefix = $prefix;
		$this->localKey = $localKey;
		$this->db = new Db($registry->get('db'), $prefix);
		$this->ledger = new CartLedger($this->db);
	}

	// ─── The door ───

	/**
	 * @param array<string,mixed> $server
	 * @return array{0:int,1:array<string,mixed>} HTTP status and answer
	 */
	public function handle(array $server, string $raw, ?Connection $conn): array {
		if (($server['REQUEST_METHOD'] ?? '') !== 'POST') {
			return [405, self::refuse('invalid_request')];
		}

		if (!self::fromThisShop($server)) {
			return [403, self::refuse('not_allowed')];
		}

		$type = strtolower(trim(explode(';', (string)($server['CONTENT_TYPE'] ?? ''))[0]));
		$request = $type === 'application/json' && strlen($raw) <= self::MAX_BODY_BYTES ? json_decode($raw, true, 8) : null;

		if (!is_array($request) || !in_array($request['op'] ?? null, ['open', 'quote', 'add', 'state'], true)) {
			return [400, self::refuse('invalid_request')];
		}

		try {
			$answer = $this->run($request, $conn);
		} catch (\Throwable $e) {
			// Another extension's change to the cart, or the database. Never
			// what was asked, and never a detail to the page.
			$this->note('cart ' . $request['op'] . ': ' . get_class($e));
			$answer = self::refuse('failed');
		}

		return [$answer['ok'] ? 200 : (self::STATUS[$answer['code']] ?? 200), $answer];
	}

	/** Did the owner turn it on? The connection is the caller's to check. */
	public static function isOn(callable $config): bool {
		return (bool)$config('module_webyar_status') && (bool)$config('module_webyar_cart');
	}

	/** The browser itself says where a request comes from; a page of another site cannot change it. */
	private static function fromThisShop(array $server): bool {
		$site = strtolower((string)($server['HTTP_SEC_FETCH_SITE'] ?? ''));
		$origin = (string)($server['HTTP_ORIGIN'] ?? '');

		if ($site !== '' && $site !== 'same-origin') {
			return false;
		}

		if ($origin === '') {
			return $site === 'same-origin';
		}

		$parts = parse_url($origin);
		$host = (string)preg_replace('/:(?:80|443)$/', '', strtolower((string)($server['HTTP_HOST'] ?? '')));

		if ($host === '' || !is_array($parts) || empty($parts['host']) || !in_array(strtolower((string)($parts['scheme'] ?? '')), ['http', 'https'], true)) {
			return false;
		}

		$port = (int)($parts['port'] ?? 0);

		return $host === strtolower((string)$parts['host']) . (in_array($port, [0, 80, 443], true) ? '' : ':' . $port);
	}

	/** @return array<string,mixed> */
	private function run(array $request, ?Connection $conn): array {
		if ($request['op'] === 'state') {
			return $this->state(self::text($request, 'token'), self::text($request, 'key'));
		}

		if ($conn === null || !self::isOn([$this->platform, 'config'])) {
			return self::refuse('not_allowed');
		}

		$quote = null;

		if ($request['op'] === 'add') {
			$quote = $this->readQuote(self::text($request, 'quote'));

			if ($quote === null) {
				return self::refuse('expired'); // not this shop's, or no longer: a new one is asked
			}
		}

		$product = $quote !== null ? (string)$quote['p'] : self::text($request, 'product_id');

		if (!preg_match('/^[1-9]\d{0,9}$/D', $product)) {
			return self::refuse('invalid_request');
		}

		$refusal = CartAuthorization::refusal(self::text($request, 'authorization'), $conn->secret(), $conn->installationId, $conn->storeId, $this->origins($conn), $product, time());

		if ($refusal !== null) {
			return self::refuse($refusal);
		}

		if ($request['op'] === 'open') {
			return $this->open((int)$product);
		}

		if ($quote !== null) {
			return $this->add(self::text($request, 'token'), self::text($request, 'quote'), $quote, self::text($request, 'key'));
		}

		$options = $request['options'] ?? null;
		$quantity = $request['quantity'] ?? null;

		if (!is_array($options) || !is_int($quantity)) {
			return self::refuse('invalid_request');
		}

		return $this->tokenHolds(self::text($request, 'token')) ? $this->price((int)$product, $options, $quantity) : self::refuse('session_changed');
	}

	/** The shop's address when it was connected, and the one it has now: the same store either way (the settings row is its own). */
	private function origins(Connection $conn): array {
		$origins = [];

		foreach ([$conn->storeUrl, (string)$this->platform->config('config_url'), (string)$this->platform->config('config_ssl')] as $address) {
			$parts = parse_url($address);

			if (!is_array($parts) || empty($parts['host']) || empty($parts['scheme'])) {
				continue;
			}

			$scheme = strtolower($parts['scheme']);
			$port = (int)($parts['port'] ?? 0);
			$origins[] = $scheme . '://' . strtolower($parts['host']) . ($port === 0 || $port === ($scheme === 'https' ? 443 : 80) ? '' : ':' . $port);
		}

		return array_values(array_unique($origins));
	}

	// ─── The operations ───

	/** @return array<string,mixed> */
	private function open(int $productId): array {
		$product = $this->product($productId);

		if (is_string($product)) {
			return self::refuse($product);
		}

		$options = $this->options($product);

		if ($options === null) {
			return self::refuse('unsupported_product');
		}

		$depends = false;
		$shown = [];

		foreach ($options as $option) {
			foreach ($option['values'] as $value) {
				$depends = $depends || ($option['required'] && $value['price_delta'] !== null);
			}

			unset($option['stock'], $option['pattern']);
			$shown[] = $option;
		}

		$price = (float)$product['special'] > 0 ? (float)$product['special'] : (float)$product['price'];
		$left = $this->told((int)$product['quantity']);

		return ['ok' => true, 'token' => $this->token(), 'cart_url' => $this->platform->link('checkout/cart'), 'product' => [
			'id'           => (string)$productId,
			'name'         => Text::clean($product['name'], 255),
			'image'        => $this->platform->imageUrl((string)$product['image']),
			'url'          => $this->platform->link('product/product', ['product_id' => $productId]),
			'options'      => $shown,
			'combinations' => null, // OpenCart knows a combination only once it is asked for
			'minimum'      => max(1, (int)$product['minimum']),
			'maximum'      => $left !== null && $left > 0 && !$this->sellsPastStock() ? min(self::MAX_QUANTITY, $left) : null,
			'step'         => 1,
			'price'        => $depends ? null : $this->money($this->platform->withTax($price, (int)$product['tax_class_id'])),
		]];
	}

	/** @return array<string,mixed> */
	private function add(string $token, string $signed, array $quote, string $key): array {
		if (!self::isKey($key)) {
			return self::refuse('invalid_request');
		}

		$session = $this->visitor();

		if (!$this->tokenHolds($token) || !hash_equals((string)$quote['s'], $this->sign('session', $session))) {
			return self::refuse('session_changed');
		}

		$known = $this->ledger->read($key, $session);

		if ($known === null) {
			if (time() > (int)$quote['x']) {
				return self::refuse('expired');
			}

			if (!$this->ledger->claim($key, $session, $signed)) {
				$known = $this->ledger->read($key, $session);

				if ($known === null) {
					return self::refuse('busy'); // the other one was refused just now
				}
			}
		}

		if ($known !== null) {
			if (in_array($known['state'], ['other', 'withdrawn'], true) || !CartLedger::sameQuote($known, $signed)) {
				return self::refuse('key_conflict');
			}

			return $known['state'] === 'done' ? ['ok' => true, 'added' => true] + $this->shownCart() : self::refuse('busy');
		}

		$lock = substr('webyar_cart_' . hash('sha256', $this->sign('lock', $session)), 0, 60);

		if ((int)($this->db->row('SELECT GET_LOCK(' . $this->db->str($lock) . ', ' . self::LOCK_WAIT . ') AS `held`')['held'] ?? 0) !== 1) {
			$this->ledger->release($key);

			return self::refuse('busy');
		}

		try {
			$answer = $this->addOnce($quote);
			$answer['ok'] ? $this->ledger->done($key) : $this->ledger->release($key);

			return $answer;
		} catch (\Throwable $e) {
			if (!$this->writing) {
				$this->ledger->release($key);

				throw $e;
			}

			// Something broke once the cart was being changed: whether it was
			// added is not known here. The key stays taken, so it cannot add
			// twice, and the visitor is sent to look at the cart.
			$this->note('cart add unfinished: ' . get_class($e));

			return self::refuse('busy');
		} finally {
			$this->db->row('SELECT RELEASE_LOCK(' . $this->db->str($lock) . ') AS `released`');
		}
	}

	/**
	 * What became of a key. `none` is final: a key nobody used is withdrawn
	 * first, so an `add` still on its way with it adds nothing.
	 *
	 * @return array<string,mixed>
	 */
	private function state(string $token, string $key): array {
		if (!self::isKey($key)) {
			return self::refuse('invalid_request');
		}

		if (!$this->tokenHolds($token)) {
			return self::refuse('session_changed');
		}

		$known = $this->ledger->read($key, $this->visitor());

		if ($known === null) {
			$this->ledger->withdraw($key, $this->visitor());
			$known = $this->ledger->read($key, $this->visitor());
		}

		// (Still nothing: an `add` was refused this very moment, or the row could not be written. Asked again.)
		$state = $known === null ? 'pending' : (in_array($known['state'], ['other', 'withdrawn'], true) ? 'none' : $known['state']);

		if ($state === 'done') {
			return ['ok' => true, 'state' => $state] + $this->shownCart();
		}

		return ['ok' => true, 'state' => $state] + ($state === 'none' ? [] : ['cart_url' => $this->platform->link('checkout/cart')]);
	}

	// ─── The product, as this visitor may see it ───

	/** @return array<string,mixed>|string the shop's own row (this store, enabled, on sale by now), or why it cannot be sold here */
	private function product(int $productId) {
		$this->registry->get('load')->model('catalog/product');
		$product = $this->registry->get('model_catalog_product')->getProduct($productId);

		if (!$product) {
			return 'product_not_found';
		}

		if ($this->platform->config('config_customer_price') && !$this->registry->get('customer')->isLogged()) {
			return 'price_hidden';
		}

		// A variant's page mixes its own values into the options, and a plan
		// is agreed to where its terms are written.
		return !empty($product['master_id']) || $this->platform->soldByPlan($productId) ? 'unsupported_product' : $product;
	}

	/**
	 * CartOption[], each with what the checks here need besides (`stock` by
	 * value id, `pattern`); null when the shop asks for something the chat
	 * cannot.
	 *
	 * @return array<int,array<string,mixed>>|null
	 */
	private function options(array $product): ?array {
		$options = [];
		$count = 0;

		foreach ($this->platform->productOptions((int)$product['product_id']) as $row) {
			$type = self::TYPES[$row['type']] ?? null;
			$option = ['id' => (string)$row['product_option_id'], 'name' => Text::clean($row['name'], 128), 'type' => $type, 'required' => (bool)$row['required'], 'values' => [], 'stock' => [], 'pattern' => ''];

			if ($type === 'text') {
				$option['max_length'] = self::MAX_TEXT;
				$option['pattern'] = html_entity_decode((string)($row['validation'] ?? ''), ENT_QUOTES, 'UTF-8');
			} elseif ($type !== null) {
				foreach ($row['product_option_value'] as $value) {
					$id = (string)$value['product_option_value_id'];
					$option['stock'][$id] = $value['subtract'] ? max(0, (int)$value['quantity']) : null;
					$option['values'][] = [
						'id'          => $id,
						'name'        => Text::clean($value['name'], 128),
						'price_delta' => $this->delta($value, (int)$product['tax_class_id']),
						// As the product's page lists them: a sold-out value is not there.
						'available'   => $option['stock'][$id] !== 0,
					];
				}
			}

			$count += count($option['values']);

			if ($type === null || ($type !== 'text' && $option['required'] && !$option['values'])) {
				return null;
			}

			if ($type === 'text' || $option['values']) {
				$options[] = $option;
			}
		}

		return count($options) > self::MAX_OPTIONS || $count > self::MAX_VALUES ? null : $options;
	}

	/** "+$5.00", as the product's page writes it beside a value. */
	private function delta(array $value, int $taxClassId): ?string {
		if ((float)$value['price'] == 0.0) {
			return null;
		}

		return ($value['price_prefix'] === '-' ? '-' : '+') . $this->money($this->platform->withTax((float)$value['price'], $taxClassId))['formatted'];
	}

	// ─── A price for one choice ───

	/**
	 * @param array<int|string,mixed> $given
	 * @return array<string,mixed> CartQuote, or a refusal
	 */
	private function price(int $productId, array $given, int $quantity): array {
		$product = $this->product($productId);

		if (is_string($product)) {
			return self::refuse($product);
		}

		$options = $this->options($product);

		if ($options === null) {
			return self::refuse('unsupported_product');
		}

		$chosen = $this->choose($options, $given);

		if (is_string($chosen)) {
			return self::refuse($chosen);
		}

		// What the cart holds already counts for the minimum, for the stock of
		// the product and for the stock of each value chosen.
		$held = 0;
		$heldOf = [];

		foreach ($this->freshCart()->getProducts() as $line) {
			if ((int)$line['product_id'] !== $productId) {
				continue;
			}

			$held += (int)$line['quantity'];

			foreach ($line['option'] as $value) {
				$id = (string)$value['product_option_value_id'];
				$heldOf[$id] = ($heldOf[$id] ?? 0) + (int)$line['quantity'];
			}
		}

		$minimum = max(1, (int)$product['minimum'] - $held);

		if ($quantity < $minimum || $quantity > self::MAX_QUANTITY) {
			return self::refuse('quantity_invalid', ['minimum' => $minimum]);
		}

		$rest = (int)$product['quantity'] - $held;
		$ofValue = false; // a chosen value has less than the product

		foreach ($chosen['stock'] as $id => $stock) {
			if ($stock - ($heldOf[$id] ?? 0) < $rest) {
				$rest = $stock - ($heldOf[$id] ?? 0);
				$ofValue = true;
			}
		}

		$line = CartProbe::line($this->registry, $this->prefix, $productId, $quantity, $chosen['option']);

		if ($line === null) {
			return self::refuse('unsupported_product'); // a cart this extension cannot read: its own page sells it
		}

		$short = $quantity > $rest || !($line['stock_status'] ?? $line['stock']);

		if ($short && !$this->sellsPastStock()) {
			if ($rest < $minimum) {
				return self::refuse('out_of_stock');
			}

			$told = $this->told($rest);

			return self::refuse('quantity_invalid', ['minimum' => $minimum] + ($told === null ? [] : ['maximum' => $told]));
		}

		$unit = $this->platform->withTax((float)$line['price'], (int)$product['tax_class_id']);
		$price = $this->money($unit);
		$total = $this->money($unit * $quantity);
		$body = Crypto::base64url((string)json_encode([
			'p' => (string)$productId,
			'o' => (object)$given,
			'q' => $quantity,
			'a' => $price['amount'],
			't' => $total['amount'],
			'c' => $price['currency'],
			's' => $this->sign('session', $this->visitor()),
			'x' => time() + self::QUOTE_LIFE,
			'n' => Crypto::random(6),
		], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));

		return [
			'ok'         => true,
			'quote'      => $body . '.' . $this->sign('quote', $body),
			'selection'  => $chosen['selection'],
			'quantity'   => $quantity,
			'unit_price' => $price,
			'total'      => $total,
			'stock'      => $short ? 'backorder' : 'in_stock',
			'left'       => $short || $ofValue ? null : $this->told((int)$product['quantity']),
		];
	}

	/**
	 * The choice as OpenCart's own form would post it, checked against what
	 * the product has: OpenCart itself adds whatever id it is given.
	 *
	 * @param array<int,array<string,mixed>> $options
	 * @param array<int|string,mixed> $given
	 * @return array{option:array<int|string,mixed>,stock:array<string,int>,selection:array<int,array{name:string,value:string}>}|string
	 */
	private function choose(array $options, array $given) {
		$out = ['option' => [], 'stock' => [], 'selection' => []];

		foreach ($options as $option) {
			$value = $given[$option['id']] ?? '';
			unset($given[$option['id']]);

			if ($option['type'] === 'text') {
				$value = is_string($value) ? trim((string)preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', str_replace("\r\n", "\n", $value))) : null;

				if ($value === null || mb_strlen($value, 'UTF-8') > self::MAX_TEXT || ($value !== '' && $option['pattern'] !== '' && !@preg_match($option['pattern'], $value))) {
					return 'options_invalid';
				}

				if ($value !== '') {
					// Escaped as OpenCart escapes everything a form sends: the
					// admin's order page prints it as it is stored.
					$out['option'][$option['id']] = htmlspecialchars($value, ENT_COMPAT, 'UTF-8');
					$out['selection'][] = ['name' => $option['name'], 'value' => $value];
				}
			} else {
				$many = $option['type'] === 'choices';
				$ids = $many ? ($value === '' ? [] : $value) : ($value === '' ? [] : [$value]);

				if (!is_array($ids)) {
					return 'options_invalid';
				}

				$names = [];

				// In the page's order, so the same choice is the same line.
				foreach ($option['values'] as $one) {
					$at = array_search($one['id'], $ids, true);

					if ($at === false) {
						continue;
					}

					unset($ids[$at]);

					if (!$one['available']) {
						return 'out_of_stock';
					}

					if ($option['stock'][$one['id']] !== null) {
						$out['stock'][$one['id']] = $option['stock'][$one['id']];
					}

					$names[] = $one['name'];
					$many ? $out['option'][$option['id']][] = $one['id'] : $out['option'][$option['id']] = $one['id'];
				}

				if ($ids) {
					return 'options_invalid'; // one of no kind, or the same one twice
				}

				if ($names) {
					$out['selection'][] = ['name' => $option['name'], 'value' => implode(', ', $names)];
				}
			}

			if ($option['required'] && !isset($out['option'][$option['id']])) {
				return 'options_required';
			}
		}

		return $given ? 'options_invalid' : $out;
	}

	/** Does the shop take orders for more than it has? */
	private function sellsPastStock(): bool {
		return (bool)$this->platform->config('config_stock_checkout');
	}

	/** A number of pieces, only where the shop's own pages tell it. */
	private function told(int $pieces): ?int {
		return $this->platform->config('config_stock_display') ? max(0, $pieces) : null;
	}

	// ─── The one write ───

	/** Under the session's lock; the cart is read from the database each time. */
	private function addOnce(array $quote): array {
		$productId = (int)$quote['p'];
		$quantity = (int)$quote['q'];
		$now = $this->price($productId, (array)$quote['o'], $quantity);

		if (!$now['ok']) {
			return $now;
		}

		if ($now['unit_price']['amount'] !== $quote['a'] || $now['total']['amount'] !== $quote['t'] || $now['unit_price']['currency'] !== $quote['c']) {
			unset($now['ok']);

			return self::refuse('price_changed', ['quote' => $now]);
		}

		$chosen = $this->choose($this->options($this->product($productId)), (array)$quote['o']);
		$before = $this->held($productId);
		$this->writing = true;
		$this->registry->get('cart')->add($productId, $quantity, $chosen['option']);

		// Added is what the shop's own table says, not what this request believes.
		if ($this->held($productId) !== $before + $quantity) {
			throw new \RuntimeException('the cart did not take it');
		}

		// As the shop's own "Add to Cart": what was chosen for the old cart is asked again.
		$session = $this->registry->get('session');

		foreach (['shipping_method', 'shipping_methods', 'payment_method', 'payment_methods', version_compare($this->platform->version(), '4.1.0.4', '>=') ? 'order_id' : 'shipping_method'] as $name) {
			unset($session->data[$name]);
		}

		$session->close();

		return ['ok' => true, 'added' => true] + $this->shownCart();
	}

	private function held(int $productId): int {
		$held = 0;

		foreach ($this->freshCart()->getProducts() as $line) {
			$held += (int)$line['product_id'] === $productId ? (int)$line['quantity'] : 0;
		}

		return $held;
	}

	/** The shop's own cart class, reading the table now: another tab may have written since this request began. */
	private function freshCart(): object {
		$class = get_class($this->registry->get('cart'));

		return new $class($this->registry);
	}

	/** @return array{cart_quantity:int,cart_url:string,refresh:array<string,string>} CartDone */
	private function shownCart(): array {
		return [
			'cart_quantity' => (int)$this->freshCart()->countProducts(),
			'cart_url'      => $this->platform->link('checkout/cart'),
			'refresh'       => $this->platform->cartRefresh(),
		];
	}

	// ─── Whose cart it is ───

	private function visitor(): string {
		return $this->registry->get('session')->getId() . '|' . (int)$this->registry->get('customer')->getId() . '|' . $this->platform->storeId();
	}

	/** The CSRF token of this protocol: this session, this customer, this store. */
	private function token(): string {
		return $this->sign('token', $this->visitor());
	}

	private function tokenHolds(string $token): bool {
		return hash_equals($this->token(), $token);
	}

	/** @return array<string,mixed>|null what this shop signed, or null */
	private function readQuote(string $signed): ?array {
		$parts = explode('.', $signed);

		if (count($parts) !== 2 || !hash_equals($this->sign('quote', $parts[0]), $parts[1])) {
			return null;
		}

		$quote = json_decode((string)Crypto::base64urlDecode($parts[0]), true);

		return is_array($quote) ? $quote : null;
	}

	/** By the key only this shop has (LocalKey): not in its database, never at Web Yar. */
	private function sign(string $purpose, string $text): string {
		return Crypto::base64url(hash_hmac('sha256', 'webyar-cart-' . $purpose . "\n" . $text, $this->localKey, true));
	}

	private static function isKey(string $key): bool {
		return preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iD', $key) === 1;
	}

	// ─── Words ───

	/** @return array{amount:string,currency:string,formatted:string} in the visitor's own currency */
	private function money(float $amount): array {
		$currency = (string)($this->registry->get('session')->data['currency'] ?? $this->platform->config('config_currency'));
		$places = (int)($this->platform->currencies()[$currency]['decimal_place'] ?? 2);

		return [
			'amount'    => number_format($this->platform->convertMoney($amount, $currency), $places, '.', ''),
			'currency'  => $currency,
			'formatted' => Text::clean($this->platform->formatMoney($amount, $currency), 60),
		];
	}

	private function note(string $what): void {
		$log = $this->registry->get('log');

		if (is_object($log)) {
			$log->write('Web Yar: ' . $what);
		}
	}

	private static function text(array $request, string $name): string {
		return is_string($request[$name] ?? null) ? $request[$name] : '';
	}

	/** @return array<string,mixed> */
	private static function refuse(string $code, array $more = []): array {
		return ['ok' => false, 'code' => $code] + $more;
	}
}
