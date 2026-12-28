<?php
namespace WebYar\OpenCart;

/**
 * Which `add` keys this shop has seen, for a day: the same key never adds
 * twice, and a visitor whose answer was lost can ask what became of it. One
 * row per key in the extension's own table; its primary key is what makes a
 * claim atomic.
 */
final class CartLedger {
	public const TABLE = 'webyar_cart_key';
	private const KEEP = 86400;
	private const RUNNING = 60;
	/** In `done`: neither running (0) nor added (1). */
	private const WITHDRAWN = 2;

	private Db $db;

	public function __construct(Db $db) {
		$this->db = $db;
	}

	/** True: the key is this request's. False: someone had it first (read()). */
	public function claim(string $key, string $session, string $quote): bool {
		return $this->insert($key, $session, $quote, 0);
	}

	/**
	 * A key that was asked about before any `add` came with it is out of use
	 * from here on: "nothing was added" stays true, however late a request of
	 * that key still arrives. Whoever writes the row first is right (read()).
	 */
	public function withdraw(string $key, string $session): void {
		$this->insert($key, $session, '', self::WITHDRAWN);
	}

	private function insert(string $key, string $session, string $quote, int $done): bool {
		$this->db->exec('DELETE FROM ' . $this->db->t(self::TABLE) . ' WHERE `created_at` < ' . (time() - self::KEEP) . ' LIMIT 50');
		$this->db->exec('INSERT IGNORE INTO ' . $this->db->t(self::TABLE) . ' SET `key_hash` = ' . $this->hash($key) . ', `session_hash` = ' . $this->hash($session) . ', `quote_hash` = ' . $this->hash($quote) . ', `done` = ' . $done . ', `created_at` = ' . time());

		return $this->db->affected() === 1;
	}

	/** After the shop's cart holds it, and before the visitor is answered. */
	public function done(string $key): void {
		$this->db->exec('UPDATE ' . $this->db->t(self::TABLE) . ' SET `done` = 1 WHERE `key_hash` = ' . $this->hash($key));
	}

	/** A refused `add` wrote nothing: the key may be used again. */
	public function release(string $key): void {
		$this->db->exec('DELETE FROM ' . $this->db->t(self::TABLE) . ' WHERE `key_hash` = ' . $this->hash($key));
	}

	/** @return array{state:string,quote:string}|null null: that key was never used. State `other`: another session's; `withdrawn`: it was asked about first, and adds nothing any more. */
	public function read(string $key, string $session): ?array {
		$row = $this->db->row('SELECT `session_hash`, `quote_hash`, `done`, `created_at` FROM ' . $this->db->t(self::TABLE) . ' WHERE `key_hash` = ' . $this->hash($key));

		if (!$row) {
			return null;
		}

		if (!hash_equals((string)$row['session_hash'], hash('sha256', $session))) {
			return ['state' => 'other', 'quote' => ''];
		}

		if ((int)$row['done'] === self::WITHDRAWN) {
			return ['state' => 'withdrawn', 'quote' => ''];
		}

		return ['state' => (int)$row['done'] ? 'done' : (time() - (int)$row['created_at'] < self::RUNNING ? 'pending' : 'unknown'), 'quote' => (string)$row['quote_hash']];
	}

	/** @param array{state:string,quote:string} $row */
	public static function sameQuote(array $row, string $quote): bool {
		return hash_equals($row['quote'], hash('sha256', $quote));
	}

	private function hash(string $text): string {
		return $this->db->str(hash('sha256', $text));
	}
}
