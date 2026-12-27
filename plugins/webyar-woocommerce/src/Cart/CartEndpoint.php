<?php
namespace WebYar\WooCommerce\Cart;

use WebYar\WooCommerce\Auth\CredentialStore;
use WebYar\WooCommerce\Support\Logger;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * `POST /?wc-ajax=webyar_cart`: how the chat on this store's own pages asks
 * for a product's options, a price, and one addition to the visitor's own
 * cart. Only a page of this site may ask, with the visitor's own session; the
 * answer never carries a CORS header and is never cached.
 *
 * Off until the owner turns it on, and closed while the store is not
 * connected. What became of an addition that was already made stays readable.
 */
final class CartEndpoint {

	public const ACTION    = 'webyar_cart';
	private const MAX_BODY = 16384;
	private const CLOSED   = array( 'invalid_request' => 400, 'not_allowed' => 403 );

	public function register(): void {
		add_action( 'wc_ajax_' . self::ACTION, array( $this, 'serve' ) );
	}

	/** Did the owner turn it on, at a store that is connected? */
	public static function is_on(): bool {
		$settings = get_option( 'webyar_wc_settings', array() );
		return is_array( $settings ) && ! empty( $settings['cart'] ) && CredentialStore::is_connected();
	}

	/** Relative, so it is always the page's own address. */
	public static function url(): string {
		return (string) \WC_AJAX::get_endpoint( self::ACTION );
	}

	public function serve(): void {
		// The visitor's browser may leave: what was begun is finished and noted.
		ignore_user_abort( true );
		ob_start();
		$raw = (string) file_get_contents( 'php://input', false, null, 0, self::MAX_BODY + 1 );
		list( $status, $body ) = self::answer( $_SERVER, $raw );
		ob_end_clean(); // whatever another plugin printed on the way is not JSON
		if ( ! headers_sent() ) {
			foreach ( array( 'Origin', 'Credentials', 'Methods', 'Headers' ) as $cors ) {
				header_remove( 'Access-Control-Allow-' . $cors ); // WooCommerce sends them to the site's own origins
			}
			header_remove( 'Access-Control-Expose-Headers' );
			status_header( $status );
			header( 'Content-Type: application/json; charset=utf-8' );
			header( 'Cache-Control: no-store, private' );
			header( 'X-Content-Type-Options: nosniff' );
			if ( 405 === $status ) {
				header( 'Allow: POST' );
			}
		}
		echo wp_json_encode( $body ); // phpcs:ignore WordPress.Security.EscapeOutput
		exit;
	}

	/**
	 * @param array<string,mixed> $server
	 * @return array{0:int,1:array<string,mixed>}
	 */
	public static function answer( array $server, string $raw ): array {
		if ( 'POST' !== ( $server['REQUEST_METHOD'] ?? '' ) ) {
			return array( 405, self::refuse( 'invalid_request' ) );
		}
		if ( ! self::from_this_site( $server ) ) {
			return array( 403, self::refuse( 'not_allowed' ) );
		}
		$type    = strtolower( trim( explode( ';', (string) ( $server['CONTENT_TYPE'] ?? '' ) )[0] ) );
		$request = 'application/json' === $type && strlen( $raw ) <= self::MAX_BODY ? json_decode( $raw, true, 8 ) : null;
		if ( ! is_array( $request ) || ! in_array( $request['op'] ?? null, array( 'open', 'quote', 'add', 'state' ), true ) ) {
			return array( 400, self::refuse( 'invalid_request' ) );
		}
		try {
			$answer = self::run( $request );
		} catch ( \Throwable $e ) {
			// Another plugin's cart rule, or the database. Never what was asked.
			Logger::error( 'cart request failed', array( 'op' => $request['op'], 'error' => get_class( $e ) ) );
			$answer = self::refuse( 'failed' );
		}
		return array( ! $answer['ok'] && isset( self::CLOSED[ $answer['code'] ] ) ? self::CLOSED[ $answer['code'] ] : 200, $answer );
	}

	/**
	 * @param array<string,mixed> $request
	 * @return array<string,mixed>
	 */
	private static function run( array $request ): array {
		if ( null === WC()->session || null === WC()->cart ) {
			return self::refuse( 'failed' );
		}
		$cart = new StoreCart();
		if ( 'state' === $request['op'] ) {
			return $cart->state( self::text( $request, 'token' ), self::text( $request, 'key' ) );
		}
		$credential = CredentialStore::get();
		if ( null === $credential || ! self::is_on() ) {
			return self::refuse( 'not_allowed' );
		}
		$quote   = 'add' === $request['op'] ? $cart->read_quote( self::text( $request, 'quote' ) ) : null;
		if ( 'add' === $request['op'] && null === $quote ) {
			return self::refuse( 'expired' ); // not this store's, or no longer: a new one is asked
		}
		$product = null !== $quote ? (string) $quote['p'] : self::text( $request, 'product_id' );
		if ( ! preg_match( '/^[1-9]\d{0,18}$/D', $product ) ) {
			return self::refuse( 'invalid_request' );
		}
		$refusal = CartAuthorization::refusal(
			self::text( $request, 'authorization' ),
			(string) $credential['installation_secret'],
			(string) ( $credential['installation_id'] ?? '' ),
			'',
			self::origins( $credential ),
			$product,
			time()
		);
		if ( null !== $refusal ) {
			return self::refuse( $refusal );
		}
		if ( 'open' === $request['op'] ) {
			return $cart->open( (int) $product );
		}
		if ( 'quote' === $request['op'] ) {
			$options  = $request['options'] ?? null;
			$quantity = $request['quantity'] ?? null;
			return is_array( $options ) && is_int( $quantity )
				? $cart->quote( self::text( $request, 'token' ), (int) $product, $options, $quantity )
				: self::refuse( 'invalid_request' );
		}
		return $cart->add( self::text( $request, 'token' ), self::text( $request, 'quote' ), $quote, self::text( $request, 'key' ) );
	}

	/** The store's address at the time it was connected, and today's (it is the same store: CredentialStore::get()). */
	private static function origins( array $credential ): array {
		$origins = array();
		foreach ( array( $credential['approved_origin'] ?? '', CredentialStore::site_address(), home_url() ) as $address ) {
			$parts = wp_parse_url( (string) $address );
			if ( ! is_array( $parts ) || empty( $parts['host'] ) ) {
				continue;
			}
			$scheme = strtolower( (string) ( $parts['scheme'] ?? 'https' ) );
			$port   = (int) ( $parts['port'] ?? 0 );
			$usual  = 0 === $port || ( 'https' === $scheme ? 443 : 80 ) === $port;
			$origins[] = $scheme . '://' . strtolower( (string) $parts['host'] ) . ( $usual ? '' : ':' . $port );
		}
		return array_values( array_unique( $origins ) );
	}

	/** The browser itself says where a request comes from; a page of another site cannot change it. */
	private static function from_this_site( array $server ): bool {
		$site   = strtolower( (string) ( $server['HTTP_SEC_FETCH_SITE'] ?? '' ) );
		$origin = (string) ( $server['HTTP_ORIGIN'] ?? '' );
		if ( '' !== $site && 'same-origin' !== $site ) {
			return false;
		}
		if ( '' === $origin ) {
			return 'same-origin' === $site;
		}
		$parts = wp_parse_url( $origin );
		$host  = (string) preg_replace( '/:(?:80|443)$/', '', strtolower( (string) ( $server['HTTP_HOST'] ?? '' ) ) );
		if ( '' === $host || ! is_array( $parts ) || empty( $parts['host'] ) || ! in_array( strtolower( (string) ( $parts['scheme'] ?? '' ) ), array( 'http', 'https' ), true ) ) {
			return false;
		}
		$port = (int) ( $parts['port'] ?? 0 );
		return $host === strtolower( (string) $parts['host'] ) . ( in_array( $port, array( 0, 80, 443 ), true ) ? '' : ':' . $port );
	}

	private static function text( array $request, string $name ): string {
		return is_string( $request[ $name ] ?? null ) ? $request[ $name ] : '';
	}

	/** @return array{ok:false,code:string} */
	public static function refuse( string $code, array $more = array() ): array {
		return array( 'ok' => false, 'code' => $code ) + $more;
	}
}
