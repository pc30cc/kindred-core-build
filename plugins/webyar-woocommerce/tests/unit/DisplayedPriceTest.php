<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Commerce\ProductReader;
use WebYar\WooCommerce\Rest\CatalogController;
use WebYar\WooCommerce\Rest\ProductController;

require_once __DIR__ . '/../support/SiteStubs.php';

/**
 * A price that leaves the shop is the one its product page shows: with or
 * without tax as WooCommerce is set to show it, for a visitor of the shop's
 * own country. The shop here is in Germany (19%) and enters prices without
 * tax.
 */
final class DisplayedPriceTest extends TestCase {

	protected function setUp(): void {
		$GLOBALS['__webyar_test_products'] = array();
		$GLOBALS['__webyar_test_filters']  = array();
		$GLOBALS['__webyar_test_options']  = array();
		$GLOBALS['__webyar_test_rates']    = array();
		$this->shop( 'incl' );
	}

	protected function tearDown(): void {
		$GLOBALS['__webyar_test_options'] = array();
		$GLOBALS['__webyar_test_filters'] = array();
		$GLOBALS['__webyar_test_rates']   = array();
		WC()->customer                    = null;
	}

	private function shop( string $shows ): void {
		update_option( 'woocommerce_calc_taxes', 'yes' );
		update_option( 'woocommerce_tax_display_shop', $shows );
	}

	/** @return array<string,?string> */
	private function prices( array $canonical ): array {
		return array_map(
			static function ( $money ) { return $money['amountMinor'] ?? null; },
			array_intersect_key( $canonical, array_flip( array( 'regularPrice', 'salePrice', 'effectivePrice' ) ) )
		);
	}

	private function availability( array $ask ): string {
		return ( new ProductController() )->availability( new WP_REST_Request( $ask ) )->get_data()['effective_price'];
	}

	public function test_prices_carry_the_tax_the_shop_shows(): void {
		$product = new WC_Product( array( 'id' => 5, 'taxable' => true, 'regular_price' => '100', 'sale_price' => '49.90', 'price' => '49.90' ) );
		$this->assertSame( array( 'regularPrice' => '119', 'salePrice' => '59.38', 'effectivePrice' => '59.38' ), $this->prices( ProductReader::to_canonical( $product ) ) );
		$this->assertSame( '59.38', $this->availability( array( 'product_id' => '5' ) ) );
	}

	public function test_a_variation_too(): void {
		$parent = new WC_Product_Variable( array( 'id' => 6, 'children' => array( 7 ), 'taxable' => true, 'price' => '100', 'regular_price' => '' ) );
		new WC_Product_Variation( array( 'id' => 7, 'parent_id' => 6, 'taxable' => true, 'price' => '100', 'regular_price' => '100' ) );
		$sent = ProductReader::to_canonical( $parent );
		$this->assertSame( array( 'regularPrice' => null, 'salePrice' => null, 'effectivePrice' => '119' ), $this->prices( $sent ), 'no price stays no price' );
		$this->assertSame( array( 'regularPrice' => '119', 'salePrice' => null, 'effectivePrice' => '119' ), $this->prices( $sent['variants'][0] ) );
		$this->assertSame( '119', $this->availability( array( 'product_id' => '6', 'variant_id' => '7' ) ) );
	}

	public function test_a_price_without_tax_is_sent_as_it_was_typed(): void {
		$product = new WC_Product( array( 'id' => 5, 'price' => '1250000.00', 'regular_price' => '1250000.00' ) );
		$this->assertSame( '1250000.00', $this->prices( ProductReader::to_canonical( $product ) )['effectivePrice'] );
		$this->assertSame( '1250000.00', $this->availability( array( 'product_id' => '5' ) ) );
	}

	public function test_a_shop_that_shows_prices_without_tax(): void {
		$this->shop( 'excl' );
		$product = new WC_Product( array( 'id' => 5, 'taxable' => true ) );
		$this->assertSame( '100', $this->prices( ProductReader::to_canonical( $product ) )['effectivePrice'] );
	}

	public function test_the_shopper_whose_request_it_is_does_not_change_it(): void {
		// A stock change is sent from inside a shopper's checkout.
		$shopper       = (object) array( 'country' => 'FR', 'vat_exempt' => true );
		WC()->customer = $shopper;
		$product       = new WC_Product( array( 'id' => 5, 'taxable' => true ) );
		$this->assertSame( '119', $this->prices( ProductReader::to_canonical( $product ) )['effectivePrice'] );
		$this->assertSame( $shopper, WC()->customer, 'the checkout keeps its customer' );
	}

	public function test_a_shop_that_locates_its_visitors_is_read_from_its_own_country(): void {
		update_option( 'woocommerce_default_customer_address', 'geolocation' );
		$product = new WC_Product( array( 'id' => 5, 'taxable' => true ) );
		$this->assertSame( '119', $this->prices( ProductReader::to_canonical( $product ) )['effectivePrice'] );
		$this->assertSame( array(), array_filter( $GLOBALS['__webyar_test_filters'] ), 'only while the price is read' );
	}

	// ── A change of the price settings changes every product ────────────

	/** @return string[] ids of the products a periodic sync gets */
	private function changed_since( string $moment ): array {
		$answer = ( new CatalogController() )->export( new WP_REST_Request( array( 'modified_after' => $moment ) ) );
		return array_column( $answer->get_data()['products'], 'externalId' );
	}

	public function test_the_next_periodic_sync_gets_every_product_after_such_a_change(): void {
		update_option( ProductReader::PRICES_SINCE_OPTION, strtotime( '2026-02-01T00:00:00+00:00' ) );
		$product = new WC_Product( array( 'id' => 5, 'taxable' => true, 'date_modified' => '2026-01-01T00:00:00+00:00' ) );
		$this->assertSame( array( '5' ), $this->changed_since( '2026-01-20T00:00:00+00:00' ) );
		$this->assertSame( array(), $this->changed_since( '2026-02-01T00:00:00+00:00' ), 'once' );
		$this->assertSame( '2026-02-01T00:00:00+00:00', ProductReader::to_canonical( $product )['updatedAt'], 'or the new price would be older than the one on record' );

		$product->set( 'date_modified', '2026-03-01T00:00:00+00:00' );
		$this->assertSame( '2026-03-01T00:00:00+00:00', ProductReader::to_canonical( $product )['updatedAt'] );
	}

	public function test_what_counts_as_such_a_change(): void {
		ProductReader::register_price_hooks();
		foreach ( array( 'update_option_woocommerce_tax_display_shop', 'update_option_woocommerce_currency' ) as $hook ) {
			update_option( ProductReader::PRICES_SINCE_OPTION, 1 );
			$before = time();
			do_action( $hook, 'a', 'b', 'c' );
			$this->assertGreaterThanOrEqual( $before, get_option( ProductReader::PRICES_SINCE_OPTION ), $hook );
		}
	}

	/** As if the last change of every price was a while ago. */
	private function settle(): void {
		update_option( ProductReader::PRICES_SINCE_OPTION, time() - 600 );
	}

	public function test_a_rate_written_for_a_shopper_elsewhere_changes_no_price(): void {
		ProductReader::register_price_hooks();
		new WC_Product( array( 'id' => 5, 'taxable' => true, 'date_modified' => '2026-01-01T00:00:00+00:00' ) );
		$this->changed_since( '' );
		$this->settle();

		// A tax service keeps the rate of every shopper's address, from inside the checkout.
		$options                        = $GLOBALS['__webyar_test_options'];
		$GLOBALS['__webyar_test_rates'] = array( '' => array( 'DE' => 0.19, 'FR' => 0.21 ) );
		do_action( 'woocommerce_tax_rate_added', 7, array( 'tax_rate_country' => 'FR' ) );
		do_action( 'woocommerce_tax_rate_updated', 7, array( 'tax_rate_country' => 'FR' ) );
		$this->assertSame( $options, $GLOBALS['__webyar_test_options'], 'nothing is written in the shopper\'s request' );
		$this->assertSame( array(), $this->changed_since( gmdate( 'c', time() - 60 ) ) );
	}

	/** @dataProvider own_rates */
	public function test_a_rate_of_the_shops_own_country_changes_every_product_once( array $rates ): void {
		update_option( 'woocommerce_price_num_decimals', 0 );
		$product = new WC_Product( array( 'id' => 5, 'taxable' => true, 'date_modified' => '2026-01-01T00:00:00+00:00' ) );
		$this->changed_since( '' );
		$this->settle();
		$this->assertSame( array(), $this->changed_since( gmdate( 'c', time() - 60 ) ) );

		$GLOBALS['__webyar_test_rates'] = $rates;
		$changed                        = time();
		$this->assertSame( array( '5' ), $this->changed_since( gmdate( 'c', $changed - 60 ) ) );
		$this->assertGreaterThanOrEqual( $changed, strtotime( ProductReader::to_canonical( $product )['updatedAt'] ) );
		$this->settle();
		$this->assertSame( array(), $this->changed_since( gmdate( 'c', time() - 60 ) ), 'once' );
	}

	public static function own_rates(): array {
		return array(
			'the standard rate'           => array( array( '' => array( 'DE' => 0.16 ) ) ),
			'by a hair, without decimals' => array( array( '' => array( 'DE' => 0.19001 ) ) ),
			'of another tax class'        => array( array( 'reduced-rate' => array( 'DE' => 0.07 ) ) ),
			'gone'                        => array( array( '' => array( 'FR' => 0.2 ) ) ),
		);
	}

	public function test_only_the_first_page_of_a_walk_looks_at_the_rates(): void {
		foreach ( array( 5, 6 ) as $id ) {
			new WC_Product( array( 'id' => $id, 'taxable' => true, 'date_modified' => '2026-01-01T00:00:00+00:00' ) );
		}
		$this->changed_since( '' );
		$this->settle();
		$since                          = get_option( ProductReader::PRICES_SINCE_OPTION );
		$GLOBALS['__webyar_test_rates'] = array( '' => array( 'DE' => 0.16 ) );
		( new CatalogController() )->export( new WP_REST_Request( array( 'page' => 2, 'per_page' => 1 ) ) );
		$this->assertSame( $since, get_option( ProductReader::PRICES_SINCE_OPTION ), 'a walk under way is not cut anew' );
	}

	public function test_a_tax_rule_that_needs_a_product_of_the_shop_does_not_stop_the_export(): void {
		new WC_Product( array( 'id' => 5, 'taxable' => true, 'date_modified' => '2026-01-01T00:00:00+00:00' ) );
		add_filter( 'woocommerce_product_is_taxable', static function ( $taxable, $product ) {
			return '' !== wc_get_product( $product->get_id() )->get_name() && $taxable;
		}, 10, 2 );
		$this->assertSame( array( '5' ), $this->changed_since( '' ) );
	}

	public function test_a_shop_updating_to_this_build_sends_its_taxed_prices_once(): void {
		new WC_Product( array( 'id' => 5, 'taxable' => true, 'date_modified' => '2026-01-01T00:00:00+00:00' ) );
		$this->assertSame( array( '5' ), $this->changed_since( gmdate( 'c', time() - 60 ) ) );
		$this->assertSame( array(), $this->changed_since( gmdate( 'c', time() + 60 ) ) );

		// Without taxes the prices are the ones it always sent.
		$GLOBALS['__webyar_test_options'] = array( 'woocommerce_calc_taxes' => 'no' );
		$this->assertSame( array(), $this->changed_since( gmdate( 'c', time() - 60 ) ) );
	}

	// ── A shop that keeps its prices to its customers ──────────────────

	/** Every number of what is sent about a product. */
	private function numbers( array $sent ): string {
		return (string) json_encode( array_intersect_key( $sent, array_flip( array( 'regularPrice', 'salePrice', 'effectivePrice', 'priceRange', 'variants' ) ) ) );
	}

	private function hide_from_guests( ?int $only = null ): void {
		$GLOBALS['__webyar_test_filters']['woocommerce_get_price_html'] = array( array( static function ( $html, $product ) use ( $only ) {
			return get_current_user_id() || ( $only && $only !== $product->get_id() ) ? $html : 'Log in, call 021 777';
		}, 2 ) );
	}

	public function test_a_price_hidden_from_visitors_never_leaves_the_shop(): void {
		$product = new WC_Product( array( 'id' => 5, 'taxable' => true, 'regular_price' => '900', 'sale_price' => '777', 'price' => '777' ) );
		$this->hide_from_guests();
		// Whoever saves the product: the administrator sees the price.
		foreach ( array( 0, 1 ) as $user ) {
			wp_set_current_user( $user );
			$sent = ProductReader::to_canonical( $product );
			$this->assertTrue( $sent['priceHidden'] );
			$this->assertSame( array( 'regularPrice' => null, 'salePrice' => null, 'effectivePrice' => null ), $this->prices( $sent ) );
			$this->assertSame( $user, get_current_user_id(), 'they stay signed in' );
			$said = ( new ProductController() )->availability( new WP_REST_Request( array( 'product_id' => '5' ) ) )->get_data();
			$this->assertSame( array( '', true ), array( $said['effective_price'], $said['price_hidden'] ) );
		}
		wp_set_current_user( 0 );
		$found = ( new ProductController() )->search( new WP_REST_Request() )->get_data()['products'];
		$this->assertDoesNotMatchRegularExpression( '/777|924|900/', $this->numbers( $found[0] ) );
		$this->assertSame( array(), ( new ProductController() )->search( new WP_REST_Request( array( 'max_price' => '5000' ) ) )->get_data()['products'], 'nor by asking what it lies between' );
	}

	public function test_a_shop_with_such_a_rule_sends_every_product_once_more(): void {
		new WC_Product( array( 'id' => 5 ) );
		$this->changed_since( '' );
		$this->settle();
		$this->assertSame( array(), $this->changed_since( gmdate( 'c', time() - 60 ) ) );
		$this->hide_from_guests();
		$this->assertSame( array( '5' ), $this->changed_since( gmdate( 'c', time() - 60 ) ) );
		$this->settle();
		$this->assertSame( array(), $this->changed_since( gmdate( 'c', time() - 60 ) ), 'once' );
	}

	public function test_nor_one_of_its_variations(): void {
		$parent = new WC_Product_Variable( array( 'id' => 6, 'children' => array( 7, 8 ), 'price' => '700', 'regular_price' => '' ) );
		new WC_Product_Variation( array( 'id' => 7, 'parent_id' => 6, 'price' => '700', 'regular_price' => '700' ) );
		$other = new WC_Product_Variation( array( 'id' => 8, 'parent_id' => 6, 'price' => '800', 'regular_price' => '800' ) );
		$this->hide_from_guests( 6 );
		$this->assertDoesNotMatchRegularExpression( '/[78]00/', $this->numbers( ProductReader::to_canonical( $parent ) ) );
		$this->assertDoesNotMatchRegularExpression( '/[78]00/', (string) json_encode( ProductReader::variant_to_canonical( $other ) ) );
		$this->hide_from_guests( 8 );
		$sent = ProductReader::to_canonical( $parent );
		$this->assertSame( array( false, true ), array_column( $sent['variants'], 'priceHidden' ) );
		$this->assertNull( $sent['variants'][1]['effectivePrice'] );
	}

	public function test_a_shop_that_hides_nothing_says_so_and_one_whose_rule_breaks_gives_no_price(): void {
		$product = new WC_Product( array( 'id' => 5, 'price' => '777' ) );
		$this->assertFalse( ProductReader::to_canonical( $product )['priceHidden'] );
		$GLOBALS['__webyar_test_filters']['woocommerce_get_price_html'] = array( array( static function () { throw new \RuntimeException( 'needs a session' ); }, 1 ) );
		$this->assertNull( ProductReader::to_canonical( $product )['effectivePrice'] );
	}

	public function test_a_product_kept_to_members_is_not_sent(): void {
		$product = new WC_Product( array( 'id' => 5 ) );
		$GLOBALS['__webyar_test_filters']['woocommerce_product_is_visible'] = array( array( static function ( $visible, $id ) { return $visible && ( 5 !== $id || get_current_user_id() ); }, 2 ) );
		wp_set_current_user( 1 );
		$this->assertFalse( ProductReader::is_public( $product ) );
		wp_set_current_user( 0 );
		$this->assertTrue( ProductReader::is_public( new WC_Product( array( 'id' => 6 ) ) ) );
	}

	public function test_the_range_is_of_all_variations(): void {
		$ids = range( 100, 159 );
		foreach ( $ids as $n => $id ) {
			new WC_Product_Variation( array( 'id' => $id, 'parent_id' => 6, 'price' => (string) ( 50 + $n ), 'regular_price' => '80' ) );
		}
		$sent = ProductReader::to_canonical( new WC_Product_Variable( array( 'id' => 6, 'children' => $ids, 'price' => '50', 'regular_price' => '' ) ) );
		$this->assertCount( 50, $sent['variants'] );
		$this->assertSame( array( '50', '109', '80' ), array_column( array( $sent['priceRange']['min'], $sent['priceRange']['max'], $sent['priceRange']['regular'] ), 'amountMinor' ) );
	}
}
