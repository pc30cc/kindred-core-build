<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Rest\OrderController;

require_once __DIR__ . '/../support/OrderStubs.php';

/**
 * A shop may number its orders with a plugin of its own; the customer knows
 * only that number. It is sent with every order, and a signed-in customer's
 * question about it is answered from their own orders. Every other path goes
 * by WooCommerce's id.
 */
final class OrderNumberTest extends TestCase {

	protected function setUp(): void {
		$GLOBALS['__webyar_test_orders']        = array();
		$GLOBALS['__webyar_test_orders_listed'] = array();
	}

	/** Asks for one order as customer 7, the way Web Yar does. @return array<string,mixed> */
	private function ask( string $number, string $customer = '7' ): array {
		$authorization = array( 'kind' => 'verified_customer', 'installationId' => 'inst', 'externalCustomerId' => $customer, 'externalOrderId' => $number );
		return ( new OrderController() )->lookup( new WP_REST_Request( array( 'order_id' => $number, 'authorization' => $authorization ) ) )->get_data();
	}

	private function id_of( string $asked ): ?string {
		return $this->ask( $asked )['external_id'] ?? null;
	}

	public function test_a_shop_without_a_numbering_plugin(): void {
		webyar_test_order( 5871, 7 );
		$answer = $this->ask( '5871' );
		$this->assertSame( array( '5871', '5871' ), array( $answer['external_id'], $answer['number'] ) );
		$this->assertSame( array(), $GLOBALS['__webyar_test_orders_listed'], 'no list is read for it' );
	}

	public function test_an_order_is_found_by_the_number_its_customer_was_given(): void {
		webyar_test_order( 5871, 7, '1042' );
		webyar_test_order( 5872, 7, '#1043' );
		webyar_test_order( 5873, 7, 'WC-1044' );
		$this->assertSame( '5871', $this->id_of( '1042' ) );
		$this->assertSame( '1042', $this->ask( '1042' )['number'] );
		$this->assertSame( '5872', $this->id_of( '1043' ) );
		$this->assertSame( '5873', $this->id_of( '1044' ), 'a question names the digits alone' );
		$this->assertNull( $this->id_of( '44' ), 'part of a number is not the number' );
	}

	public function test_the_number_wins_over_an_id_that_happens_to_be_the_same(): void {
		webyar_test_order( 1042, 7, '900' );
		webyar_test_order( 5871, 7, '1042' );
		$this->assertSame( '5871', $this->id_of( '1042' ) );
		$this->assertSame( '1042', $this->id_of( '900' ) );
	}

	public function test_the_id_still_answers_when_no_number_does(): void {
		webyar_test_order( 5871, 7, '1042' );
		$this->assertSame( '5871', $this->id_of( '5871' ) );
	}

	public function test_only_their_own_orders_are_searched(): void {
		webyar_test_order( 1042, 8, '12' );   // another customer's order has that id
		webyar_test_order( 5871, 8, '1043' ); // and another one has that number
		webyar_test_order( 5872, 0, '1044' ); // a guest's
		foreach ( array( '1042', '1043', '1044' ) as $number ) {
			$this->assertSame( array( 'found' => false ), $this->ask( $number ) );
		}
		$this->assertSame( array( 'found' => false ), $this->ask( '1044', '0' ), 'customer 0 is no customer' );
		$this->assertSame( array( 7, 7, 7 ), $GLOBALS['__webyar_test_orders_listed'] );
	}

	public function test_a_verified_guest_is_answered_by_id_as_their_contact_was_checked(): void {
		webyar_test_order( 5871, 0, '1042' );
		$guest = static function ( string $id ): array {
			$authorization = array( 'kind' => 'verified_guest', 'verificationProofToken' => 'p', 'externalOrderId' => $id );
			return ( new OrderController() )->lookup( new WP_REST_Request( array( 'order_id' => $id, 'authorization' => $authorization ) ) )->get_data();
		};
		$this->assertTrue( $guest( '5871' )['found'] );
		$this->assertFalse( $guest( '1042' )['found'] );
	}

	public function test_the_customers_list_carries_both(): void {
		webyar_test_order( 5871, 7, '1042' );
		$authorization = array( 'kind' => 'verified_customer', 'externalCustomerId' => '7' );
		$orders        = ( new OrderController() )->lookup( new WP_REST_Request( array( 'customer_id' => '7', 'authorization' => $authorization ) ) )->get_data()['orders'];
		$this->assertSame( array( array( '5871', '1042' ) ), array_map( static function ( $o ) { return array( $o['external_id'], $o['number'] ); }, $orders ) );
	}
}
