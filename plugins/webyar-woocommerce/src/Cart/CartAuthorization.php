<?php
namespace WebYar\WooCommerce\Cart;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * What WebYar signs for the visitor's browser: a try at the cart for one
 * product of this store, for two minutes. `<payload>.<HMAC-SHA256>`, both
 * base64url, with the installation's secret, which only the store and WebYar
 * hold. It names no visitor and decides nothing about the price, the stock or
 * the session: those are the store's own (StoreCart).
 */
final class CartAuthorization {

	/** Keeps it apart from a signed request, which uses the same secret. */
	private const PURPOSE = "shop-cart/1\n";
	private const LIFE    = 120;
	private const SKEW    = 120;

	/**
	 * @param string[] $origins    the store's own origins
	 * @return string|null null when it holds; else `not_allowed` or `expired`
	 */
	public static function refusal( string $token, string $secret, string $installation_id, string $store_id, array $origins, string $product_id, int $now ): ?string {
		$payload = self::read( $token, $secret );
		if (
			null === $payload || 1 !== ( $payload['v'] ?? null )
			|| '' === $installation_id || $installation_id !== ( $payload['iid'] ?? null )
			|| $store_id !== ( $payload['st'] ?? null )
			|| ! in_array( $payload['org'] ?? null, $origins, true )
			|| '' === $product_id || $product_id !== ( $payload['pid'] ?? null )
			|| ! is_int( $payload['iat'] ?? null ) || ! is_int( $payload['exp'] ?? null )
			|| $payload['exp'] - $payload['iat'] > self::LIFE
		) {
			return 'not_allowed';
		}
		return $payload['iat'] - self::SKEW <= $now && $now <= $payload['exp'] + self::SKEW ? null : 'expired';
	}

	/** @return array<string,mixed>|null the payload, once the signature is right */
	private static function read( string $token, string $secret ): ?array {
		$parts = explode( '.', $token );
		if ( '' === $secret || strlen( $token ) > 2000 || 2 !== count( $parts ) ) {
			return null;
		}
		if ( ! hash_equals( self::encode( hash_hmac( 'sha256', self::PURPOSE . $parts[0], $secret, true ) ), $parts[1] ) ) {
			return null;
		}
		$payload = json_decode( self::decode( $parts[0] ), true );
		return is_array( $payload ) ? $payload : null;
	}

	public static function encode( string $bytes ): string {
		return rtrim( strtr( base64_encode( $bytes ), '+/', '-_' ), '=' ); // phpcs:ignore
	}

	public static function decode( string $text ): string {
		return (string) base64_decode( strtr( $text, '-_', '+/' ), true ); // phpcs:ignore
	}
}
