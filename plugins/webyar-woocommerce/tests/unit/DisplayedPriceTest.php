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
}
