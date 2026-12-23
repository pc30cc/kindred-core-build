<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Admin\ConnectionController;
use WebYar\WooCommerce\Admin\SettingsPage;
use WebYar\WooCommerce\Events\EventDelivery;

require_once __DIR__ . '/../support/SiteStubs.php';

/**
 * Web Yar names why it refuses a signed request. Only a refused credential
 * asks the owner to connect again; a clock that is off asks for the clock.
 */
final class RefusedRequestTest extends TestCase {

	private const REJECTED = 'Connection credentials rejected';
	private const CLOCK    = 'This server’s clock is wrong';

	protected function setUp(): void {
		$GLOBALS['__webyar_test_queue'] = array();
		$GLOBALS['__webyar_test_posts'] = array();
		$GLOBALS['__webyar_test_caps']  = array( 'manage_woocommerce', 'manage_options' );
		webyar_test_connect();
	}

	protected function tearDown(): void {
		$GLOBALS['__webyar_test_options'] = array();
		$GLOBALS['__webyar_test_caps']    = array();
		unset( $GLOBALS['__webyar_test_post_answer'] );
	}

	/** @return array<string,array{0:int,1:string,2:string,3:int}> [ status, reason, what the settings page says, jobs queued again ] */
	public function refusals(): array {
		return array(
			'a signature it does not accept'  => array( 400, 'bad_signature', self::REJECTED, 0 ),
			'an installation it does not know' => array( 401, 'unknown_installation', self::REJECTED, 0 ),
			'a connection that was removed'   => array( 403, 'commerce_not_connected', self::REJECTED, 0 ),
			'a refusal without a reason'      => array( 401, '', self::REJECTED, 0 ),
			'a clock that is off'             => array( 401, 'clock_skew', self::CLOCK, 1 ),
			'a request it has seen'           => array( 401, 'replay', 'Store connected', 1 ),
			'an event it cannot read'         => array( 400, 'invalid_event_shape', 'Store connected', 0 ),
		);
	}

	private function answer( int $status, string $reason = '' ): void {
		$GLOBALS['__webyar_test_post_answer'] = array(
			'response' => array( 'code' => $status ),
			'body'     => '' === $reason ? '<html>no</html>' : json_encode( array( 'error' => $reason ) ),
		);
	}

	private function page(): string {
		ob_start();
		( new SettingsPage() )->render();
		return (string) ob_get_clean();
	}

	private function press_test(): string {
		try {
			( new ConnectionController() )->test_connection();
		} catch ( WebYarTestRedirect $e ) {
			return rawurldecode( rawurldecode( $e->getMessage() ) );
		}
		$this->fail( 'no redirect' );
	}

	/** @dataProvider refusals */
	public function test_an_event_that_is_refused( int $status, string $reason, string $says, int $again ): void {
		$this->answer( $status, $reason );
		( new EventDelivery() )->handle( array( 'event_id' => 'e1', 'type' => 'product.deleted', 'entity_id' => '5', 'payload' => array( 'externalId' => '5' ) ) );
		$html = $this->page();
		foreach ( array( self::REJECTED, self::CLOCK, 'Store connected' ) as $line ) {
			$this->assertSame( $line === $says, false !== strpos( $html, $line ), $line );
		}
		$this->assertCount( $again, $GLOBALS['__webyar_test_queue'] );
	}

	/** @dataProvider refusals */
	public function test_the_test_button_judges_it_the_same_way( int $status, string $reason, string $says ): void {
		$this->answer( $status, $reason );
		$notice = $this->press_test();
		$this->assertStringContainsString( 'webyar_notice=error', $notice );
		$this->assertSame( self::REJECTED === $says, false !== strpos( $notice, 'Disconnect and reconnect' ) );
		$this->assertSame( self::CLOCK === $says, false !== strpos( $notice, 'clock' ) );
		$this->assertStringContainsString( $says, $this->page() );
	}

	public function test_an_accepted_request_ends_the_warning(): void {
		$this->answer( 401, 'clock_skew' );
		$this->press_test();
		$this->assertStringContainsString( self::CLOCK, $this->page() );
		$this->answer( 200 );
		$this->assertStringContainsString( 'webyar_notice=success', $this->press_test() );
		$this->assertStringContainsString( 'Store connected', $this->page() );
	}
}
