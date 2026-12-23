<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Events\WooEventSubscriber;
use WebYar\WooCommerce\Rest\CatalogController;
use WebYar\WooCommerce\Rest\ProductController;

require_once __DIR__ . '/../support/SiteStubs.php';

/**
 * Only what a visitor can find in the shop leaves it: published products that
 * are not hidden from the catalogue and need no password, and their enabled
 * variations. A product that stops being one is reported as removed, because
 * the catalogue on Web Yar's side is kept by these events.
 */
final class PublicProductsTest extends TestCase {

	protected function setUp(): void {
		$GLOBALS['__webyar_test_products'] = array();
		$GLOBALS['__webyar_test_queue']    = array();
		webyar_test_connect();
	}

	protected function tearDown(): void {
		$GLOBALS['__webyar_test_options'] = array();
		$GLOBALS['__webyar_test_filters'] = array();
	}

	/** @return array<string,array{0:array<string,string>}> */
	public function withheld(): array {
		return array(
			'draft'              => array( array( 'status' => 'draft' ) ),
			'pending review'     => array( array( 'status' => 'pending' ) ),
			'private'            => array( array( 'status' => 'private' ) ),
			'scheduled'          => array( array( 'status' => 'future' ) ),
			'hidden'             => array( array( 'catalog_visibility' => 'hidden' ) ),
			'password-protected' => array( array( 'post_password' => 'secret' ) ),
		);
	}

	/** @return array<int,array{0:string,1:string}> [ type, entity id ] of every queued event */
	private function queued(): array {
		return array_map( static function ( $e ) { return array( $e['type'], $e['entity_id'] ); }, $GLOBALS['__webyar_test_queue'] );
	}

	public function test_a_published_product_is_sent(): void {
		new WC_Product( array( 'id' => 5 ) );
		$events = new WooEventSubscriber();
		$events->on_product_created( 5 );
		$events->on_product_updated( 5 );
		$events->on_stock_changed( wc_get_product( 5 ) );
		$this->assertSame( array( array( 'product.created', '5' ), array( 'product.updated', '5' ), array( 'stock.changed', '5' ) ), $this->queued() );
	}

	/** @dataProvider withheld */
	public function test_a_product_taken_off_the_shop_is_reported_as_removed( array $props ): void {
		new WC_Product( array( 'id' => 5, 'name' => 'Unannounced' ) + $props );
		( new WooEventSubscriber() )->on_product_updated( 5 );
		$this->assertSame( array( array( 'product.deleted', '5' ) ), $this->queued() );
		$this->assertSame( array( 'externalId' => '5' ), $GLOBALS['__webyar_test_queue'][0]['payload'], 'a removal carries the id and nothing else' );
	}

	/** @dataProvider withheld */
	public function test_nothing_else_is_said_about_it( array $props ): void {
		// Created unpublished: Web Yar never had it, so there is nothing to
		// remove. Its stock or a variation: the product's own save reports it.
		$parent    = new WC_Product_Variable( array( 'id' => 6, 'children' => array( 7 ) ) + $props );
		$variation = new WC_Product_Variation( array( 'id' => 7, 'parent_id' => 6 ) );
		$events    = new WooEventSubscriber();
		if ( 'publish' === $parent->get_status() ) {
			$events->on_status_transition( 'publish', 'new', $this->post( 6 ) );
		}
		$events->on_product_created( 6 );
		$events->on_stock_changed( $parent );
		$events->on_variation_saved( 7 );
		$events->on_variation_stock_changed( $variation );
		$events->flush_status_changes();
		$this->assertSame( array(), $this->queued() );
	}

	public function test_a_variation_switched_off_is_removed_and_left_out_of_its_product(): void {
		new WC_Product_Variable( array( 'id' => 6, 'children' => array( 7, 8 ) ) );
		new WC_Product_Variation( array( 'id' => 7, 'parent_id' => 6 ) );
		$off    = new WC_Product_Variation( array( 'id' => 8, 'parent_id' => 6, 'status' => 'private' ) );
		$events = new WooEventSubscriber();
		$events->on_variation_saved( 7 );
		$events->on_variation_saved( 8 );
		$events->on_variation_stock_changed( $off );
		$events->on_product_updated( 6 );
		$this->assertSame( array( array( 'variation.updated', '7' ), array( 'variation.deleted', '8' ), array( 'product.updated', '6' ) ), $this->queued() );
		$this->assertSame( array( '7' ), array_column( $GLOBALS['__webyar_test_queue'][2]['payload']['variants'], 'externalId' ) );
	}

	/** @dataProvider withheld */
	public function test_the_shop_answers_about_it_as_about_a_missing_product( array $props ): void {
		new WC_Product( array( 'id' => 4 ) );
		new WC_Product_Variable( array( 'id' => 6, 'children' => array( 7 ) ) + $props );
		new WC_Product_Variation( array( 'id' => 7, 'parent_id' => 6 ) );
		$rest = new ProductController();

		$resolved = $rest->resolve( new WP_REST_Request( array( 'ids' => array( '4', '6', '7', '99' ) ) ) )->get_data();
		$this->assertSame( array( '4' ), array_column( $resolved['products'], 'externalId' ) );

		foreach ( array( array( 'product_id' => '6' ), array( 'product_id' => '6', 'variant_id' => '7' ), array( 'product_id' => '99' ) ) as $ask ) {
			$answer = $rest->availability( new WP_REST_Request( $ask ) );
			$this->assertSame( array( 404, array( 'found' => false ) ), array( $answer->get_status(), $answer->get_data() ) );
		}
		$this->assertSame( 404, $rest->reviews( new WP_REST_Request( array( 'product_id' => '6' ) ) )->get_status() );
		$this->assertSame( 200, $rest->reviews( new WP_REST_Request( array( 'product_id' => '4' ) ) )->get_status() );

		$this->assertSame( array( '4' ), array_column( $rest->search( new WP_REST_Request() )->get_data()['products'], 'externalId' ) );
		$this->assertSame( array( '4' ), array_column( ( new CatalogController() )->export( new WP_REST_Request() )->get_data()['products'], 'externalId' ) );
	}

	/** @dataProvider withheld */
	public function test_a_page_of_the_export_with_more_to_come_is_never_empty( array $props ): void {
		// A walk that is told of more after nothing at all has no way to know
		// an end: withheld products take no place on a page.
		foreach ( range( 1, 6 ) as $id ) {
			new WC_Product( array( 'id' => $id ) + ( $id < 6 ? $props : array() ) );
		}
		new WC_Product( array( 'id' => 7, 'catalog_visibility' => 'search' ) );
		new WC_Product( array( 'id' => 8, 'catalog_visibility' => 'catalog' ) );
		ProductController::register_query_filters();
		$walk = array();
		$page = 0;
		do {
			$answer = ( new CatalogController() )->export( new WP_REST_Request( array( 'page' => ++$page, 'per_page' => 2 ) ) )->get_data();
			$walk[] = array_column( $answer['products'], 'externalId' );
		} while ( $answer['has_more'] );
		$this->assertSame( array( array( '6', '7' ), array( '8' ) ), $walk );
	}

	// ── Published or withdrawn without a WooCommerce save ──────────────

	private function post( int $id, string $type = 'product' ): object {
		return (object) array( 'ID' => $id, 'post_type' => $type );
	}

	public function test_a_scheduled_product_is_sent_when_wordpress_publishes_it(): void {
		// The cron job only switches the post's status: no WooCommerce hook
		// fires and the modified date stays what the last edit left.
		$before = gmdate( 'c' );
		new WC_Product( array( 'id' => 5 ) );
		$events = new WooEventSubscriber();
		$events->on_status_transition( 'publish', 'future', $this->post( 5 ) );
		$events->flush_status_changes();
		$this->assertSame( array( array( 'product.updated', '5' ) ), $this->queued() );
		$event = $GLOBALS['__webyar_test_queue'][0];
		$this->assertGreaterThanOrEqual( $before, $event['entity_version'], 'newer than the removal its scheduling reported' );
		$this->assertSame( $event['entity_version'], $event['payload']['updatedAt'] );
	}

	public function test_a_product_withdrawn_by_a_plain_status_change_is_removed(): void {
		new WC_Product( array( 'id' => 5, 'status' => 'draft' ) );
		$events = new WooEventSubscriber();
		$events->on_status_transition( 'draft', 'publish', $this->post( 5 ) );
		$events->flush_status_changes();
		$this->assertSame( array( array( 'product.deleted', '5' ) ), $this->queued() );
	}

	public function test_a_woocommerce_save_reports_its_status_change_once(): void {
		// Inside a save the transition comes first, before the prices are
		// stored; the save's own event follows and is the one that counts.
		new WC_Product( array( 'id' => 5 ) );
		$events = new WooEventSubscriber();
		$events->on_status_transition( 'publish', 'draft', $this->post( 5 ) );
		$events->on_product_updated( 5 );
		$events->flush_status_changes();
		$this->assertSame( array( array( 'product.updated', '5' ) ), $this->queued() );
	}

	public function test_other_transitions_are_not_ours(): void {
		new WC_Product( array( 'id' => 5 ) );
		$events = new WooEventSubscriber();
		$events->on_status_transition( 'publish', 'publish', $this->post( 5 ) );
		$events->on_status_transition( 'pending', 'draft', $this->post( 5 ) );
		$events->on_status_transition( 'trash', 'publish', $this->post( 5 ) ); // wp_trash_post reports it, below
		$events->on_status_transition( 'publish', 'draft', $this->post( 9, 'post' ) );
		$events->flush_status_changes();
		$this->assertSame( array(), $this->queued() );
	}

	public function test_a_product_withdrawn_and_then_deleted_is_removed_once(): void {
		new WC_Product( array( 'id' => 5, 'status' => 'trash' ) );
		$events = new WooEventSubscriber();
		$events->on_status_transition( 'draft', 'publish', $this->post( 5 ) );
		$events->on_product_maybe_deleted( 5 );
		$events->flush_status_changes();
		$this->assertSame( array( array( 'product.deleted', '5' ) ), $this->queued() );
	}
}
