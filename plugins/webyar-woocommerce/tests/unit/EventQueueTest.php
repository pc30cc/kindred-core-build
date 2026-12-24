<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Events\WooEventSubscriber;

require_once __DIR__ . '/../support/SiteStubs.php';

/**
 * A save or a checkout queues the name of what changed, which fits the queue
 * whatever the product holds; the delivery says what the shop shows by then.
 */
final class EventQueueTest extends TestCase {

	protected function setUp(): void {
		$GLOBALS['__webyar_test_products'] = array();
		$GLOBALS['__webyar_test_queue']    = array();
		$GLOBALS['__webyar_test_posts']    = array();
		webyar_test_connect();
	}

	protected function tearDown(): void {
		$GLOBALS['__webyar_test_options'] = array();
		unset( $GLOBALS['__webyar_test_post_answer'], $GLOBALS['__webyar_test_queue_room'] );
	}

	public function test_a_product_of_any_size_is_queued_and_sent_whole(): void {
		$shirt = new WC_Product_Variable( array( 'id' => 6, 'name' => str_repeat( 'پیراهن ', 20 ), 'children' => range( 100, 149 ) ) );
		foreach ( range( 100, 149 ) as $id ) {
			new WC_Product_Variation( array( 'id' => $id, 'parent_id' => 6 ) );
		}
		( new WooEventSubscriber() )->on_stock_changed( $shirt );
		$this->assertCount( 1, $GLOBALS['__webyar_test_queue'] );
		$sent = webyar_test_deliver();
		$this->assertSame( array( 'stock.changed', '6' ), array( $sent[0]['type'], $sent[0]['entity_id'] ) );
		$this->assertCount( 50, $sent[0]['payload']['variants'] );
	}

	public function test_a_full_queue_never_stops_a_checkout(): void {
		$GLOBALS['__webyar_test_queue_room'] = 0;
		$product = new WC_Product( array( 'id' => 5 ) );
		$events  = new WooEventSubscriber();
		$events->on_stock_changed( $product );
		$events->on_order_status_changed( 9, 'pending', 'processing' );
		$this->assertSame( array(), $GLOBALS['__webyar_test_queue'] );
	}

	public function test_what_is_sent_is_what_the_shop_shows_when_it_leaves(): void {
		$product = new WC_Product( array( 'id' => 5, 'price' => '100' ) );
		( new WooEventSubscriber() )->on_product_updated( 5 );
		$product->set( 'price', '80' );
		$product->set( 'date_modified', '2026-02-01T00:00:00+00:00' );
		$event = webyar_test_deliver()[0];
		$this->assertSame( '80', $event['payload']['effectivePrice']['amountMinor'] );
		$this->assertSame( array( '2026-02-01T00:00:00+00:00', '2026-02-01T00:00:00+00:00' ), array( $event['entity_version'], $event['payload']['updatedAt'] ) );
	}

	public function test_a_variation_names_its_product(): void {
		new WC_Product_Variable( array( 'id' => 6, 'children' => array( 7 ) ) );
		$variation = new WC_Product_Variation( array( 'id' => 7, 'parent_id' => 6 ) );
		$events    = new WooEventSubscriber();
		$events->on_variation_saved( 7 );
		$events->on_variation_stock_changed( $variation );
		$sent = webyar_test_deliver();
		$this->assertSame( array( 'variation.updated', 'stock.changed' ), array_column( $sent, 'type' ) );
		foreach ( $sent as $event ) {
			$this->assertSame( array( '7', '7', '6' ), array( $event['entity_id'], $event['payload']['externalId'], $event['payload']['parentExternalId'] ) );
		}
		$this->assertSame( '7', $sent[1]['payload']['variantExternalId'] );
	}

	/** @return array<string,array{0:array<string,string>|null}> */
	public function goneByThen(): array {
		return array(
			'withdrawn' => array( array( 'status' => 'draft' ) ),
			'hidden'    => array( array( 'catalog_visibility' => 'hidden' ) ),
			'deleted'   => array( null ),
		);
	}

	/** @dataProvider goneByThen */
	public function test_a_product_that_left_the_shop_meanwhile_is_not_described( ?array $change ): void {
		$product = new WC_Product( array( 'id' => 5 ) );
		$events  = new WooEventSubscriber();
		$events->on_product_updated( 5 );
		if ( null === $change ) {
			$events->on_product_maybe_deleted( 5 );
			$GLOBALS['__webyar_test_products'] = array();
		} else {
			$product->set( key( $change ), current( $change ) );
			$events->on_product_updated( 5 );
		}
		$this->assertSame( array( 'product.deleted' ), array_column( webyar_test_deliver(), 'type' ), 'its removal says it all' );
	}

	public function test_an_event_queued_by_an_older_build_is_sent_as_it_is(): void {
		$old = array(
			'event_id' => 'e1', 'type' => 'product.updated', 'entity_id' => '5', 'entity_version' => '2026-01-01T00:00:00+00:00',
			'occurred_at' => '2026-01-01T00:00:00+00:00', 'protocol_version' => 'webyar-commerce/1', 'payload' => array( 'externalId' => '5', 'title' => 'As it was' ),
		);
		$GLOBALS['__webyar_test_queue'] = array( $old );
		$this->assertSame( array( $old ), webyar_test_deliver() );
	}

	public function test_a_retry_describes_the_product_again(): void {
		$product = new WC_Product( array( 'id' => 5 ) );
		( new WooEventSubscriber() )->on_product_updated( 5 );
		$GLOBALS['__webyar_test_post_answer'] = array( 'response' => array( 'code' => 500 ), 'body' => '{}' );
		$first = webyar_test_deliver()[0];
		$this->assertCount( 1, $GLOBALS['__webyar_test_queue'] );
		unset( $GLOBALS['__webyar_test_post_answer'] );
		$product->set( 'name', 'Renamed' );
		$second = webyar_test_deliver()[0];
		$this->assertSame( $first['event_id'], $second['event_id'] );
		$this->assertSame( 'Renamed', $second['payload']['title'] );
	}
}
