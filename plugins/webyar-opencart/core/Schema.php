<?php
namespace WebYar\OpenCart;

/**
 * Installs the extension's own table and records which optional columns this
 * OpenCart build has: at install/upgrade time, and once more when a call finds
 * that the shop has changed its OpenCart version since — never per request.
 *
 * Within 4.1.x alone the product SKU moved from `product.sku` (4.1.0.0) to
 * the `product_code` table (4.1.0.3+), and 3.0.x keeps specials in their own
 * `product_special` table while 4.1.x folds them into `product_discount`.
 * The flags recorded here are what the read services branch on.
 */
final class Schema {
	/** Flags read outside the install steps are read again after this long. */
	private const RECHECK_SECONDS = 600;

	private Db $db;
	private string $database;

	public function __construct(Db $db, string $database) {
		$this->db = $db;
		$this->database = $database;
	}

	public function install(): void {
		$this->db->exec('CREATE TABLE IF NOT EXISTS ' . $this->db->t('webyar_nonce') . ' (
			`nonce_hash` CHAR(64) NOT NULL,
			`created_at` INT UNSIGNED NOT NULL,
			PRIMARY KEY (`nonce_hash`),
			KEY `created_at` (`created_at`)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
		$this->installCart();
	}

	/** The keys of the chat's cart (CartLedger): with the rest at install, and when the owner turns the cart on in a shop installed before 1.2.0. */
	public function installCart(): void {
		$this->db->exec('CREATE TABLE IF NOT EXISTS ' . $this->db->t(CartLedger::TABLE) . ' (
			`key_hash` CHAR(64) NOT NULL,
			`session_hash` CHAR(64) NOT NULL,
			`quote_hash` CHAR(64) NOT NULL,
			`done` TINYINT(1) UNSIGNED NOT NULL DEFAULT 0,
			`created_at` INT UNSIGNED NOT NULL,
			PRIMARY KEY (`key_hash`),
			KEY `created_at` (`created_at`)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
	}

	public function hasCart(): bool {
		return $this->hasTable(CartLedger::TABLE);
	}

	public function uninstall(): void {
		$this->db->exec('DROP TABLE IF EXISTS ' . $this->db->t(CartLedger::TABLE));
		$this->db->exec('DROP TABLE IF EXISTS ' . $this->db->t('webyar_nonce'));
	}

	/** @return array<string,bool|string> */
	public function detect(string $version): array {
		return [
			'version'            => $version,
			'product_sku'        => $this->hasColumn('product', 'sku'),
			'product_code'       => $this->hasTable('product_code'),
			'product_special'    => $this->hasTable('product_special'),
			'discount_special'   => $this->hasColumn('product_discount', 'special'),
			'discount_type'      => $this->hasColumn('product_discount', 'type'),
			'product_rating'     => $this->hasColumn('product', 'rating'),
			'product_master'     => $this->hasColumn('product', 'master_id'),
			'order_method_json'  => version_compare($version, '4.0.0.0', '>='),
			'return_table'       => $this->hasTable('return'),
		];
	}

	/**
	 * The flags for the OpenCart version that is running: the stored ones, or
	 * read again when they were recorded on another version. An upgrade puts
	 * its files in place before it changes the tables, so flags read here hold
	 * for a while only; the install steps (`connector` set) settle them on the
	 * next visit to the settings page.
	 *
	 * @param array<string,mixed> $stored
	 * @return array<string,mixed>
	 */
	public function current(array $stored, string $version, Settings $settings): array {
		if (($stored['version'] ?? '') === $version && (isset($stored['connector']) || (int)($stored['detected_at'] ?? 0) > time() - self::RECHECK_SECONDS)) {
			return $stored;
		}

		$flags = $this->detect($version) + ['detected_at' => time()];
		$settings->set(0, 'schema', $flags);

		return $flags;
	}

	private function hasTable(string $table): bool {
		return (bool)$this->db->row("SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = " . $this->db->str($this->database) . " AND TABLE_NAME = " . $this->db->str($this->prefix() . $table) . ' LIMIT 1');
	}

	private function hasColumn(string $table, string $column): bool {
		return (bool)$this->db->row("SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = " . $this->db->str($this->database) . " AND TABLE_NAME = " . $this->db->str($this->prefix() . $table) . " AND COLUMN_NAME = " . $this->db->str($column) . ' LIMIT 1');
	}

	private function prefix(): string {
		return trim(str_replace('`', '', $this->db->t('')), '`');
	}
}
