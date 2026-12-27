<?php
/**
 * Just enough of WooCommerce's product API to run the real ProductReader,
 * WooEventSubscriber and product/catalog REST controllers without a shop.
 * Products live in `$GLOBALS['__webyar_test_products']` by id; events the
 * plugin queues land in `$GLOBALS['__webyar_test_queue']`.
 */
require_once __DIR__ . '/RestStubs.php';

if ( ! class_exists( 'WC_Product' ) ) {
	class WC_Product {
		/** @var array<string,mixed> */
		protected $props;

		public function __construct( array $props = array() ) {
			$this->props = array_merge( array(
				'id'                 => 1,
				'type'               => 'simple',
				'name'               => 'Product',
				'status'             => 'publish',
				'catalog_visibility' => 'visible',
				'post_password'      => '',
				'price'              => '100',
				'regular_price'      => '100',
				'sale_price'         => '',
				'taxable'            => false,
				'date_modified'      => '2026-01-01T00:00:00+00:00',
				'parent_id'          => 0,
				'children'           => array(),
			), $props );
			// As in WooCommerce, one made of nothing is no product of the shop.
			if ( $props ) {
				$GLOBALS['__webyar_test_products'][ $this->props['id'] ] = $this;
			} else {
				$this->props = array_merge( $this->props, array( 'id' => 0, 'taxable' => wc_tax_enabled() ) );
			}
		}
		public function set_tax_class( string $class ): void { $this->props['tax_class'] = $class; }
		public function get_tax_class(): string { return $this->props['tax_class'] ?? ''; }
		/** Test helper: change a property of the stored product. */
		public function set( string $key, $value ): void { $this->props[ $key ] = $value; }

		public function get_id(): int { return (int) $this->props['id']; }
		public function get_type(): string { return $this->props['type']; }
		public function is_type( $type ): bool { return in_array( $this->props['type'], (array) $type, true ); }
		public function get_name(): string { return $this->props['name']; }
		public function get_status(): string { return $this->props['status']; }
		public function get_catalog_visibility(): string { return $this->props['catalog_visibility']; }
		public function get_post_password(): string { return $this->props['post_password']; }
		public function get_parent_id(): int { return (int) $this->props['parent_id']; }
		public function get_children(): array { return $this->props['children']; }
		public function get_sku(): string { return ''; }
		public function get_short_description(): string { return ''; }
		public function get_description(): string { return ''; }
		public function get_regular_price(): string { return $this->props['regular_price']; }
		public function get_sale_price(): string { return $this->props['sale_price']; }
		public function get_price(): string { return $this->props['price']; }
		public function get_price_html(): string {
			return (string) apply_filters( 'woocommerce_get_price_html', '' === $this->get_price() ? '' : wc_price( wc_get_price_to_display( $this ) ), $this );
		}
		public function is_on_sale(): bool { return '' !== $this->props['sale_price']; }
		public function is_taxable(): bool { return (bool) apply_filters( 'woocommerce_product_is_taxable', $this->props['taxable'], $this ); }
		public function is_on_backorder(): bool { return false; }
		public function is_in_stock(): bool { return true; }
		public function managing_stock(): bool { return false; }
		public function get_stock_quantity() { return null; }
		public function get_attributes(): array { return array(); }
		public function get_image_id(): int { return 0; }
		public function is_virtual(): bool { return false; }
		public function is_downloadable(): bool { return false; }
		public function get_average_rating(): string { return '0'; }
		public function get_review_count(): int { return 0; }
		public function get_date_modified() { return new WC_DateTime( $this->props['date_modified'] ); }
	}
	class WC_Product_Variable extends WC_Product {
		public function __construct( array $props = array() ) { parent::__construct( array_merge( array( 'type' => 'variable' ), $props ) ); }
		/** Of all its variations, the cheapest first, as WooCommerce sorts them. */
		public function get_variation_prices( $for_display = false ): array {
			$prices = array( 'price' => array(), 'regular_price' => array() );
			foreach ( $this->props['children'] as $id ) {
				$variation                       = wc_get_product( $id );
				$prices['price'][ $id ]         = wc_format_decimal( wc_get_price_to_display( $variation ), wc_get_price_decimals() );
				$prices['regular_price'][ $id ] = wc_format_decimal( wc_get_price_to_display( $variation, array( 'price' => $variation->get_regular_price() ) ), wc_get_price_decimals() );
			}
			asort( $prices['price'] );
			return $prices;
		}
	}
	class WC_Product_Variation extends WC_Product {
		public function __construct( array $props = array() ) { parent::__construct( array_merge( array( 'type' => 'variation' ), $props ) ); }
		public function get_variation_attributes( $with_prefix = true ): array { return array(); }
	}
}

if ( ! function_exists( 'wc_get_product' ) ) {
	function wc_get_product( $id = false ) { return $GLOBALS['__webyar_test_products'][ (int) $id ] ?? false; }
	/**
	 * Only what the readers ask for: a page of the products of one status,
	 * changed after a moment, as ids or objects. As in WooCommerce, a query var
	 * it does not know changes nothing by itself: a filter turns it into
	 * WP_Query arguments, of which the password and the visibility terms are
	 * read here.
	 */
	function wc_get_products( array $args ) {
		$query = apply_filters( 'woocommerce_product_data_store_cpt_get_products_query', array(), $args );
		$found = array_values( array_filter(
			$GLOBALS['__webyar_test_products'] ?? array(),
			static function ( $p ) use ( $args, $query ) {
				$after = (int) ltrim( $args['date_modified'] ?? '', '>' );
				return ! $p->is_type( 'variation' ) && $p->get_status() === $args['status'] && $p->get_date_modified()->getTimestamp() > $after
					&& ( ! isset( $query['has_password'] ) || $query['has_password'] === ( '' !== $p->get_post_password() ) )
					&& webyar_test_has_terms( $p, $query['tax_query'] ?? array() );
			}
		) );
		$limit = (int) ( $args['limit'] ?? 10 );
		$page  = array_slice( $found, ( (int) ( $args['page'] ?? 1 ) - 1 ) * $limit, $limit );
		$ids   = 'ids' === ( $args['return'] ?? '' );
		$out   = $ids ? array_map( static function ( $p ) { return $p->get_id(); }, $page ) : $page;
		return empty( $args['paginate'] ) ? $out : (object) array( 'products' => $out, 'max_num_pages' => (int) ceil( count( $found ) / $limit ) );
	}
	/** WP_Tax_Query over the two terms WooCommerce keeps a product's catalogue visibility in. */
	function webyar_test_has_terms( $product, array $clauses ): bool {
		$excluded = array(
			'visible' => array(),
			'catalog' => array( 'exclude-from-search' ),
			'search'  => array( 'exclude-from-catalog' ),
			'hidden'  => array( 'exclude-from-catalog', 'exclude-from-search' ),
		)[ $product->get_catalog_visibility() ];
		$any      = 'OR' === ( $clauses['relation'] ?? 'AND' );
		unset( $clauses['relation'] );
		foreach ( $clauses as $clause ) {
			$ok = isset( $clause['taxonomy'] )
				? ( 'NOT IN' === $clause['operator'] ) === ! array_intersect( (array) $clause['terms'], $excluded )
				: webyar_test_has_terms( $product, $clause );
			if ( $ok === $any ) {
				return $any;
			}
		}
		return ! $any || ! $clauses;
	}
	function wc_attribute_label( $name ) { return $name; }
	function get_woocommerce_currency(): string { return apply_filters( 'woocommerce_currency', 'EUR' ); }
	function get_permalink( $id ) { return $GLOBALS['__webyar_test_permalinks'][ (int) $id ] ?? 'https://shop.example.com/?p=' . $id; }
	function get_the_terms( $id, $taxonomy ) { return false; }
	function get_comments( array $args ): array { return array(); }
	function get_post_type( $id ) { return isset( $GLOBALS['__webyar_test_products'][ (int) $id ] ) ? 'product' : false; }
}

if ( ! function_exists( 'wp_strip_all_tags' ) ) {
	function wp_strip_all_tags( string $text ): string { return trim( strip_tags( $text ) ); }
}

if ( ! function_exists( 'wc_get_price_to_display' ) ) {
	/**
	 * WooCommerce's tax display, for prices entered without tax: the rate is
	 * the one of the current customer's country, else of the shop's when the
	 * location rules name it, else none (WC_Tax::get_tax_location()).
	 * `$GLOBALS['__webyar_test_rates']` holds the rates by class and country.
	 */
	/** Nobody in particular: where the shop's rules put a new visitor. */
	class WC_Customer {
		public $vat_exempt = false;
		public $country;
		public function __construct( $id = 0 ) { $this->country = 'base' === get_option( 'woocommerce_default_customer_address', 'base' ) ? 'DE' : ''; }
	}
	function wc_price( $price ): string { return '<span class="woocommerce-Price-amount amount">' . number_format( (float) $price, wc_get_price_decimals() ) . '&nbsp;EUR</span>'; }
	class WC_Tax {
		public static function get_tax_class_slugs(): array { return array( 'reduced-rate' ); }
	}
	function WC() {
		static $wc = null;
		if ( null === $wc ) {
			$wc            = new stdClass();
			$wc->customer  = null;
			$wc->countries = new class() {
				public function get_base_country(): string { return 'DE'; }
				public function get_base_state(): string { return ''; }
				public function get_base_postcode(): string { return ''; }
				public function get_base_city(): string { return ''; }
				public function get_country_calling_code( $cc ) { return array( 'DE' => '+49', 'IR' => '+98', 'TR' => '+90', 'GB' => '+44', 'US' => '+1' )[ $cc ] ?? ''; }
			};
		}
		return $wc;
	}
	function wc_tax_enabled(): bool { return 'yes' === get_option( 'woocommerce_calc_taxes' ); }
	function wc_get_price_decimals(): int { return (int) get_option( 'woocommerce_price_num_decimals', 2 ); }
	function wc_format_decimal( $number, $dp = false, bool $trim_zeros = false ): string {
		$out = number_format( (float) $number, (int) $dp, '.', '' );
		return $trim_zeros && false !== strpos( $out, '.' ) ? rtrim( rtrim( $out, '0' ), '.' ) : $out;
	}
	function wc_get_price_to_display( $product, array $args = array() ) {
		$price    = (float) ( $args['price'] ?? $product->get_price() ) * ( $args['qty'] ?? 1 );
		$customer = WC()->customer;
		if ( ! $product->is_taxable() || 'incl' !== get_option( 'woocommerce_tax_display_shop' ) || ( $customer && $customer->vat_exempt ) ) {
			return $price;
		}
		$location = array();
		if ( $customer ) {
			$location = array( $customer->country, '', '', '' );
		} elseif ( 'base' === get_option( 'woocommerce_default_customer_address', 'base' ) ) {
			$location = array( 'DE', '', '', '' );
		}
		$location = apply_filters( 'woocommerce_get_tax_location', $location, '', $customer );
		$rates    = $GLOBALS['__webyar_test_rates'][ $product->get_tax_class() ] ?? array( 'DE' => 0.19, 'FR' => 0.2 );
		return round( $price * ( 1 + ( $rates[ $location[0] ?? '' ] ?? 0 ) ), wc_get_price_decimals() );
	}
}

if ( ! function_exists( 'as_schedule_single_action' ) ) {
	/** As Action Scheduler, which refuses arguments past the 8,000 characters of its column. */
	function as_schedule_single_action( $time, string $hook, array $args = array(), string $group = '' ) {
		if ( strlen( json_encode( $args ) ) > ( $GLOBALS['__webyar_test_queue_room'] ?? 8000 ) ) {
			throw new RuntimeException( 'ActionScheduler_Action::$args too long.' );
		}
		$GLOBALS['__webyar_test_queue'][] = $args['event'];
		return count( $GLOBALS['__webyar_test_queue'] );
	}
	function wp_generate_uuid4(): string { return bin2hex( random_bytes( 16 ) ); }
}

require_once __DIR__ . '/../../src/Commerce/ProductReader.php';
require_once __DIR__ . '/../../src/Events/EventQueue.php';
require_once __DIR__ . '/../../src/Events/WooEventSubscriber.php';
require_once __DIR__ . '/../../src/Rest/CatalogController.php';
require_once __DIR__ . '/../../src/Rest/ProductController.php';
