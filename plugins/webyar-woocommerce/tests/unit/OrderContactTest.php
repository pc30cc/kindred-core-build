<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Commerce\OrderReader;
use WebYar\WooCommerce\Rest\OrderController;

require_once __DIR__ . '/../support/ProductStubs.php';
require_once __DIR__ . '/../support/OrderStubs.php';

/**
 * A guest names their order and the contact on it. The same phone is written
 * in many ways, and an order without a contact has none to match.
 */
final class OrderContactTest extends TestCase {

	private function verified( array $order, array $given ): bool {
		$GLOBALS['__webyar_test_orders'] = array( 100 => new WC_Order( $order + array( 'id' => 100, 'customer_id' => 0 ) ) );
		return ( new OrderController() )->verify_contact( new WP_REST_Request( $given + array( 'order_id' => '100' ) ) )->get_data()['matched'];
	}

	/** @return array<int,array{0:string,1:string,2:string}> [ country, on the order, given by the guest ] */
	public function samePhone(): array {
		return array(
			array( 'IR', '09121234567', '09121234567' ),
			array( 'IR', '09121234567', '+989121234567' ),
			array( 'IR', '09121234567', '00989121234567' ),
			array( 'IR', '0912 123 4567', '9121234567' ),
			array( 'IR', '۰۹۱۲۱۲۳۴۵۶۷', '09121234567' ),
			array( 'IR', '+98 (0)912-123-4567', '٠٩١٢١٢٣٤٥٦٧' ),
			array( 'IR', '989121234567', '09121234567' ),
			array( 'TR', '0532 123 45 67', '+905321234567' ),
			array( 'GB', '07700 900123', '447700900123' ),
			array( 'US', '(202) 555-0123', '+1 202 555 0123' ),
			array( 'US', '12025550123', '2025550123' ),
			// No country on the order: the shop's own (DE here).
			array( '', '01512 3456789', '+4915123456789' ),
			// A number of another country than the order's, in full on both sides.
			array( 'IR', '+90 532 123 45 67', '00905321234567' ),
		);
	}

	/** @dataProvider samePhone */
	public function test_the_same_phone_matches_however_it_is_written( string $country, string $on_order, string $given ): void {
		$this->assertTrue( $this->verified( array( 'country' => $country, 'phone' => $on_order ), array( 'phone' => $given ) ) );
	}

	/** @return array<int,array{0:string,1:string,2:string}> */
	public function anotherPhone(): array {
		return array(
			array( 'IR', '09121234567', '09121234568' ),
			array( 'IR', '09121234567', '+909121234567' ),
			array( 'IR', '09121234567', '4567' ),
			array( 'IR', '09121234567', '' ),
			array( 'IR', '', '-' ),
			array( 'IR', '-', 'no phone' ),
			array( 'IR', '123', '123' ),
		);
	}

	/** @dataProvider anotherPhone */
	public function test_nothing_else_does( string $country, string $on_order, string $given ): void {
		$this->assertFalse( $this->verified( array( 'country' => $country, 'phone' => $on_order ), array( 'phone' => $given ) ) );
	}

	public function test_an_email_matches_only_when_the_order_has_one(): void {
		$this->assertTrue( $this->verified( array( 'email' => 'Shopper@example.com ' ), array( 'email' => ' shopper@EXAMPLE.com' ) ) );
		$this->assertFalse( $this->verified( array( 'email' => 'shopper@example.com' ), array( 'email' => 'other@example.com' ) ) );
		$this->assertFalse( $this->verified( array( 'email' => '' ), array( 'email' => ' ' ) ) );
	}

	public function test_a_phone_is_masked_in_any_digits(): void {
		$order = new WC_Order( array( 'id' => 100, 'customer_id' => 0, 'phone' => '۰۹۱۲۱۲۳۴۵۶۷' ) );
		$this->assertSame( '*******4567', OrderReader::to_canonical( $order )['masked_phone'] );
	}
}
