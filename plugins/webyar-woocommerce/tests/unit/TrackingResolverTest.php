<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Commerce\TrackingResolver;

require_once __DIR__ . '/../support/OrderStubs.php';

/** The carrier of a shipment, as WooCommerce Shipment Tracking stores it. */
final class TrackingResolverTest extends TestCase {

	/** @return array<string,array{0:array<string,string>,1:?string}> */
	public function shipments(): array {
		return array(
			'one of the list'                  => array( array( 'tracking_provider' => 'dhl', 'custom_tracking_provider' => '' ), 'dhl' ),
			'a custom one: the list is empty'  => array( array( 'tracking_provider' => '', 'custom_tracking_provider' => 'Tipax' ), 'Tipax' ),
			'a custom one alone'               => array( array( 'custom_tracking_provider' => 'Tipax' ), 'Tipax' ),
			'neither was filled in'            => array( array( 'tracking_provider' => '', 'custom_tracking_provider' => '' ), null ),
			'neither is there'                 => array( array(), null ),
		);
	}

	/** @dataProvider shipments */
	public function test_the_carrier( array $shipment, ?string $carrier ): void {
		webyar_test_order( 100, 7, null, array( 'tracking_number' => 'TRK-1' ) + $shipment );
		$tracking = TrackingResolver::resolve( wc_get_order( 100 ) );
		$this->assertSame( array( $carrier, 'TRK-1' ), array( $tracking['carrier'], $tracking['trackingNumber'] ) );
	}
}
