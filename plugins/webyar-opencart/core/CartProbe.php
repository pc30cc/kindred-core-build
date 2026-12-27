<?php
namespace WebYar\OpenCart;

/**
 * "What would this line cost in the cart?", asked of the shop's own cart class
 * without touching the cart.
 *
 * It stands in for OpenCart's `db` object while ONE throwaway cart object
 * reads: every SELECT goes to the database as it is, except that the visitor's
 * cart rows come back with one line more; nothing that writes gets through.
 * So the price is worked out by the shop's own code (specials, quantity
 * discounts over all lines of a product, option prices, whatever another
 * extension changed in it), in this release's way, and an unconfirmed quote
 * leaves no trace.
 */
final class CartProbe {
	/** The id the extra line has; the database counts from 1. */
	private const LINE = '-1';

	/** @var object */
	private $db;
	private string $table;
	private int $productId;
	private int $quantity;
	private string $option;
	private ?string $line = null;

	/** @param array<int|string,mixed> $option as OpenCart's own form posts it */
	public function __construct(object $db, string $prefix, int $productId, int $quantity, array $option) {
		$this->db = $db;
		$this->table = $prefix . 'cart';
		$this->productId = $productId;
		$this->quantity = $quantity;
		$this->option = (string)json_encode($option);
	}

	/**
	 * The line as the shop's cart class makes it; null when it makes none.
	 *
	 * @return array<string,mixed>|null
	 */
	public static function line(object $registry, string $prefix, int $productId, int $quantity, array $option): ?array {
		$probe = new self($registry->get('db'), $prefix, $productId, $quantity, $option);
		$copy = clone $registry;
		$copy->set('db', $probe);
		$class = get_class($registry->get('cart'));

		foreach ((new $class($copy))->getProducts() as $line) {
			if ($probe->line !== null && (string)$line['cart_id'] === $probe->line) {
				return $line;
			}
		}

		return null;
	}

	/** @return mixed */
	public function query($sql, ...$more) {
		if (!preg_match('/^\s*SELECT\b/i', $sql)) {
			return true;
		}

		$result = $this->db->query($sql, ...$more);

		if (is_object($result) && preg_match('/^\s*SELECT\s+\*\s+FROM\s+`?' . preg_quote($this->table, '/') . '`?\s+WHERE\b/i', $sql)) {
			$result = clone $result;
			$result->rows = $this->with($result->rows);
			$result->row = $result->rows[0];
			$result->num_rows = count($result->rows);
		}

		return $result;
	}

	/** The same thing twice is one line, as in the shop's own add(). */
	private function with(array $rows): array {
		foreach ($rows as $i => $row) {
			if ((int)$row['product_id'] === $this->productId && $row['option'] === $this->option && empty($row['recurring_id']) && empty($row['subscription_plan_id'])) {
				$rows[$i]['quantity'] = (int)$row['quantity'] + $this->quantity;
				$this->line = (string)$row['cart_id'];

				return $rows;
			}
		}

		$this->line = self::LINE;
		$rows[] = ['cart_id' => self::LINE, 'product_id' => (string)$this->productId, 'quantity' => (string)$this->quantity, 'option' => $this->option,
			'recurring_id' => '0', 'subscription_plan_id' => '0', 'override' => '[]', 'api_id' => '0', 'store_id' => '0', 'customer_id' => '0', 'session_id' => '', 'date_added' => date('Y-m-d H:i:s')];

		return $rows;
	}

	public function escape($value) {
		return $this->db->escape($value);
	}

	public function countAffected(): int {
		return 0;
	}

	public function getLastId(): int {
		return 0;
	}
}
