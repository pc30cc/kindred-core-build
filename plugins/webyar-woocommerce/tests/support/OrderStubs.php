<?php
/**
 * An in-memory order table under the plugin's real order readers, so the
 * order routes run end to end without WooCommerce. A test fills
 * `$GLOBALS['__webyar_test_orders']` with webyar_test_order(); the customers
 * whose orders were listed land in `$GLOBALS['__webyar_test_orders_listed']`.
 */
require_once __DIR__ . '/RestStubs.php';

if ( ! class_exists( 'WC_Order' ) ) {
	class WC_Order {
		private $props;
		public function __construct( array $props ) { $this->props = $props; }
		public function get_id(): int { return $this->props['id']; }
		public function get_type(): string { return 'shop_order'; }
		public function get_customer_id(): int { return $this->props['customer_id']; }
		public function get_order_number() { return $this->props['number'] ?? $this->props['id']; }
		public function get_status(): string { return 'processing'; }
		public function get_currency(): string { return 'EUR'; }
		public function get_total(): string { return '10.00'; }
		public function get_items(): array { return array(); }
		public function get_date_created() { return new WC_DateTime( '2026-01-01T00:00:00+00:00' ); }
		public function get_date_modified() { return new WC_DateTime( '2026-01-02T00:00:00+00:00' ); }
		public function get_billing_email(): string { return $this->props['email'] ?? 'shopper@example.com'; }
		public function get_billing_phone(): string { return $this->props['phone'] ?? ''; }
		public function get_billing_country(): string { return $this->props['country'] ?? ''; }
		public function get_meta( string $key ) { return $this->props['meta'][ $key ] ?? ''; }
	}

	/** Puts an order in the table; $number is what an order-number plugin calls it. */
	function webyar_test_order( int $id, int $customer_id, ?string $number = null, array $tracking = array() ): void {
		$GLOBALS['__webyar_test_orders'][ $id ] = new WC_Order( array(
			'id'          => $id,
			'customer_id' => $customer_id,
			'number'      => $number,
			'meta'        => $tracking ? array( '_wc_shipment_tracking_items' => array( $tracking ) ) : array(),
		) );
	}
	function wc_get_order( $id ) { return $GLOBALS['__webyar_test_orders'][ (int) $id ] ?? false; }
	/** One customer's orders, the newest (here: the highest id) first. */
	function wc_get_orders( array $args ): array {
		$GLOBALS['__webyar_test_orders_listed'][] = $args['customer_id'];
		$own = array_filter( $GLOBALS['__webyar_test_orders'], static function ( $o ) use ( $args ) { return $o->get_customer_id() === $args['customer_id']; } );
		krsort( $own );
		return array_slice( array_values( $own ), 0, $args['limit'] );
	}
}
if ( ! function_exists( 'wp_strip_all_tags' ) ) {
	function wp_strip_all_tags( string $text ): string { return trim( strip_tags( $text ) ); }
}

require_once __DIR__ . '/../../src/Commerce/OrderReader.php';
require_once __DIR__ . '/../../src/Commerce/TrackingResolver.php';
require_once __DIR__ . '/../../src/Rest/OrderController.php';
