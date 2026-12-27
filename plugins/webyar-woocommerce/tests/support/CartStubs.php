<?php
/**
 * A shop in memory for the chat's cart: products with a stock, variations,
 * WooCommerce's cart, the session row it is saved in, the options table and
 * the lock. As in WooCommerce, a request works on its own copy of the
 * session's row and saves it whole.
 */
require_once __DIR__ . '/SiteStubs.php';

if ( ! class_exists( 'WebYarTestCart' ) ) {
	/** What WooCommerce says of a product by its `stock` (none: not counted), `backorders`, `in_stock`, `single` (one per order) and `button` (sold from a list). */
	trait WebYarTestStock {
		private function has( string $prop ): bool { return ! empty( $this->props[ $prop ] ); }
		public function managing_stock(): bool { return isset( $this->props['stock'] ); }
		public function get_stock_quantity() { return $this->props['stock'] ?? null; }
		public function get_stock_managed_by_id(): int { return $this->get_id(); }
		public function is_in_stock(): bool { return $this->props['in_stock'] ?? ( ! $this->managing_stock() || $this->has( 'backorders' ) || $this->props['stock'] > 0 ); }
		public function has_enough_stock( $quantity ): bool { return ! $this->managing_stock() || $this->has( 'backorders' ) || $this->props['stock'] >= $quantity; }
		public function is_on_backorder( $quantity = 0 ): bool { return $this->managing_stock() && $this->has( 'backorders' ) && $this->props['stock'] < $quantity; }
		public function get_availability(): array { return array( 'availability' => $this->managing_stock() && 'no_amount' !== get_option( 'woocommerce_stock_format', '' ) ? $this->props['stock'] . ' in stock' : '' ); }
		public function is_sold_individually(): bool { return $this->has( 'single' ); }
		public function get_min_purchase_quantity(): int { return 1; }
		public function get_max_purchase_quantity() { return $this->has( 'single' ) ? 1 : ( $this->managing_stock() && ! $this->has( 'backorders' ) ? $this->props['stock'] : -1 ); }
		public function is_purchasable(): bool { return (bool) apply_filters( 'woocommerce_is_purchasable', '' !== $this->get_price(), $this ); }
		public function supports( string $feature ): bool { return 'ajax_add_to_cart' === $feature && ( $this->props['button'] ?? true ); }
	}
	class WebYarTestSimple extends WC_Product {
		use WebYarTestStock;
	}
	class WebYarTestVariable extends WC_Product_Variable {
		use WebYarTestStock;
		public function get_variation_attributes(): array { return $this->props['attributes']; }
		public function get_variation_price( string $which = 'min', $for_display = false ): string {
			$prices = array_values( $this->get_variation_prices( $for_display )['price'] );
			return 'min' === $which ? $prices[0] : end( $prices );
		}
	}
	class WebYarTestVariation extends WC_Product_Variation {
		use WebYarTestStock;
		public function get_variation_attributes( $with_prefix = true ): array { return $this->props['attributes']; }
	}

	class WC_Data_Store {
		public static function load( string $type ): self { return new self(); }
		/** The first variation that names every value that was chosen, or takes any (''). */
		public function find_matching_product_variation( $product, array $chosen = array() ): int {
			foreach ( $product->get_children() as $id ) {
				$wanted = array_filter( wc_get_product( $id )->get_variation_attributes(), 'strlen' );
				if ( array_intersect_assoc( $wanted, $chosen ) === $wanted ) {
					return $id;
				}
			}
			return 0;
		}
	}

	/** WooCommerce's sessions: `$rows` is its table, by customer id. */
	class WebYarTestSession {
		/** @var array<string,array<string,string>> each value serialized */
		public static $rows = array();
		/** @var array<string,bool> whose browser has the session's cookie */
		public static $cookies = array();
		/** The database takes no write. */
		public static $broken = false;
		private $id;
		private $data;

		public function __construct( string $id ) {
			$this->id   = $id;
			$this->data = self::$rows[ $id ] ?? array();
		}
		public function get_customer_id(): string { return $this->id; }
		public function has_session(): bool { return isset( self::$cookies[ $this->id ] ); }
		public function set_customer_session_cookie( $set ): void { self::$cookies[ $this->id ] = (bool) $set; }
		public function get( string $name, $default = null ) { return isset( $this->data[ $name ] ) ? unserialize( $this->data[ $name ] ) : $default; }
		public function set( string $name, $value ): void { $this->data[ $name ] = serialize( $value ); }
		public function __unset( $name ) { unset( $this->data[ $name ] ); }
		public function get_session( string $id, $default = false ) { return self::$rows[ $id ] ?? $default; }
		public function save_data(): void {
			if ( $this->has_session() && ! self::$broken ) {
				self::$rows[ $this->id ] = $this->data;
			}
		}
	}

	/** Its cart: each line with a product object of its own, which another plugin may price once more. */
	class WebYarTestCart {
		private $lines   = array();
		private $removed = array();

		public function get_cart(): array { return $this->lines; }
		public function set_cart_contents( array $lines ): void { $this->lines = $lines; }
		public function get_removed_cart_contents(): array { return $this->removed; }
		public function set_removed_cart_contents( array $lines ): void { $this->removed = $lines; }
		public function get_cart_contents_count() { return array_sum( array_column( $this->lines, 'quantity' ) ); }
		public function get_cart_from_session(): void {
			foreach ( WC()->session->get( 'cart', array() ) as $key => $line ) {
				$this->lines[ $key ] = $line + array( 'data' => clone wc_get_product( $line['variation_id'] ? $line['variation_id'] : $line['product_id'] ) );
			}
		}
		public function get_cart_item_quantities(): array {
			$held = array();
			foreach ( $this->lines as $line ) {
				$id          = $line['data']->get_stock_managed_by_id();
				$held[ $id ] = ( $held[ $id ] ?? 0 ) + $line['quantity'];
			}
			return $held;
		}
		public function add_to_cart( $product_id, $quantity = 1, $variation_id = 0, $variation = array() ) {
			$key                  = md5( wp_json_encode( array( $product_id, $variation_id, $variation ) ) );
			$this->lines[ $key ] = array( 'quantity' => $quantity + ( $this->lines[ $key ]['quantity'] ?? 0 ) ) + ( $this->lines[ $key ] ?? array(
				'product_id'   => $product_id,
				'variation_id' => $variation_id,
				'variation'    => $variation,
				'data'         => clone wc_get_product( $variation_id ? $variation_id : $product_id ),
			) );
			$this->calculate_totals();
			do_action( 'woocommerce_add_to_cart', $key );
			return $key;
		}
		public function set_quantity( string $key, $quantity, $refresh = true ): void {
			$this->lines[ $key ]['quantity'] = $quantity;
			$this->calculate_totals();
		}
		public function remove_cart_item( string $key ): void {
			$this->removed[ $key ] = $this->lines[ $key ];
			unset( $this->lines[ $key ] );
		}
		public function calculate_totals(): void {
			do_action( 'woocommerce_before_calculate_totals', $this );
			WC()->session->set( 'cart', array_map( static function ( $line ) { return array_diff_key( $line, array( 'data' => 1 ) ); }, $this->lines ) );
		}
	}

	/** The options table (CartLedger) and MySQL's lock; a prepared statement is its text and its values. */
	class WebYarTestDb {
		public $options = 'wp_options';
		/** @var array<string,string> */
		public $rows = array();
		/** Another tab of the same visitor holds the lock. */
		public $busy = false;
		/** @var callable|null what another tab wrote until it gave the lock back */
		public $meanwhile = null;
		/** @var string[] the locks that are held */
		public $held = array();

		public function esc_like( string $text ): string { return $text; }
		public function prepare( string $sql, ...$values ): array { return array( $sql, $values ); }
		public function query( array $statement ): int {
			list( $sql, $v ) = $statement;
			switch ( strtok( $sql, ' ' ) ) {
				case 'INSERT':
					$new         = ! isset( $this->rows[ $v[0] ] );
					$this->rows += array( $v[0] => $v[1] );
					return $new ? 1 : 0;
				case 'UPDATE':
					$this->rows[ $v[1] ] = $v[0];
					return 1;
				case 'DELETE':
					unset( $this->rows[ $v[0] ] );
					return 1;
				default:
					$this->held = array_values( array_diff( $this->held, $v ) );
					return 1;
			}
		}
		public function get_var( array $statement ) {
			list( $sql, $v ) = $statement;
			if ( false === strpos( $sql, 'GET_LOCK' ) ) {
				return $this->rows[ $v[0] ] ?? null;
			}
			if ( $this->busy ) {
				return '0';
			}
			if ( $this->meanwhile ) {
				( $this->meanwhile )();
			}
			$this->held[] = $v[0];
			return '1';
		}
		public function get_results( array $statement ): array {
			$out = array();
			foreach ( $this->rows as $name => $value ) {
				$out[] = (object) array( 'option_name' => $name, 'option_value' => $value );
			}
			return array_slice( $out, 0, 50 );
		}
	}

	function wc_get_cart_url(): string { return home_url( '/cart/' ); }
	function wc_get_notices(): array { return $GLOBALS['__webyar_test_notices'] ?? array(); }
	function wc_set_notices( array $notices ): void { $GLOBALS['__webyar_test_notices'] = $notices; }
	function wc_format_stock_quantity_for_display( $quantity, $product ): string { return (string) $quantity; }
	function taxonomy_exists( string $name ): bool { return isset( $GLOBALS['__webyar_test_terms'][ $name ] ); }
	function wc_get_product_terms( $id, string $name, array $args = array() ): array { return $GLOBALS['__webyar_test_terms'][ $name ]; }
	function sanitize_title( string $title ): string { return strtolower( preg_replace( '/[^a-z0-9_]+/i', '-', $title ) ); }
	function maybe_unserialize( $value ) { return is_string( $value ) && preg_match( '/^[aObisdN][:;]/', $value ) ? unserialize( $value ) : $value; }
	function wp_salt( string $scheme = 'auth' ): string { return 'test-salt-' . $scheme; }
	function wp_generate_password( int $length = 12, bool $special = true ): string { return substr( bin2hex( random_bytes( $length ) ), 0, $length ); }
	/** WordPress's own is the user's, and so one for all guests. */
	function wp_create_nonce( $action = -1 ): string { return substr( hash( 'sha256', $action . '|' . get_current_user_id() ), 0, 10 ); }
	function wp_verify_nonce( string $nonce, $action = -1 ) { return hash_equals( wp_create_nonce( $action ), $nonce ) ? 1 : false; }
}
