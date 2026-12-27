<?php
namespace WebYar\WooCommerce\Cart;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Which `add` keys this store has seen, for a day: the same key never adds
 * twice, and a visitor whose answer was lost can ask what became of it.
 *
 * One option row per key (`autoload` no), written and read past the options
 * cache: `INSERT IGNORE` on the unique name is what makes a claim atomic.
 */
final class CartLedger {

	private const PREFIX  = 'webyar_cart_';
	private const KEEP    = 86400;
	private const RUNNING = 60;

	/** True: the key is this request's. False: someone had it first (read()). */
	public static function claim( string $key, string $session, string $quote ): bool {
		return self::insert( $key, self::row( $session, $quote, false ) );
	}

	private static function insert( string $key, string $row ): bool {
		global $wpdb;
		self::prune();
		return 1 === (int) $wpdb->query( // phpcs:ignore WordPress.DB
			$wpdb->prepare( "INSERT IGNORE INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, %s, 'no')", self::name( $key ), $row )
		);
	}

	/**
	 * A key that was asked about before any `add` came with it is out of use
	 * from here on: "nothing was added" stays true, however late a request of
	 * that key still arrives. Whoever writes the row first is right (read()).
	 */
	public static function withdraw( string $key, string $session ): void {
		self::insert( $key, self::row( $session, '', false, true ) );
	}

	/** After the store's cart is saved, and before the visitor is answered. */
	public static function done( string $key, string $session, string $quote ): void {
		global $wpdb;
		$wpdb->query( // phpcs:ignore WordPress.DB
			$wpdb->prepare( "UPDATE {$wpdb->options} SET option_value = %s WHERE option_name = %s", self::row( $session, $quote, true ), self::name( $key ) )
		);
	}

	/** A refused `add` wrote nothing: the key may be used again. */
	public static function release( string $key ): void {
		global $wpdb;
		$wpdb->query( $wpdb->prepare( "DELETE FROM {$wpdb->options} WHERE option_name = %s", self::name( $key ) ) ); // phpcs:ignore WordPress.DB
	}

	/** @return array{state:string,quote:string}|null null: that key was never used. State `other`: another session did; `withdrawn`: it was asked about first, and adds nothing any more. */
	public static function read( string $key, string $session ): ?array {
		global $wpdb;
		$row = json_decode( (string) $wpdb->get_var( $wpdb->prepare( "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", self::name( $key ) ) ), true ); // phpcs:ignore WordPress.DB
		if ( ! is_array( $row ) || ! isset( $row['s'], $row['q'], $row['t'] ) ) {
			return null;
		}
		if ( ! hash_equals( (string) $row['s'], self::hash( $session ) ) ) {
			return array( 'state' => 'other', 'quote' => '' );
		}
		if ( ! empty( $row['w'] ) ) {
			return array( 'state' => 'withdrawn', 'quote' => '' );
		}
		$state = ! empty( $row['d'] ) ? 'done' : ( time() - (int) $row['t'] < self::RUNNING ? 'pending' : 'unknown' );
		return array( 'state' => $state, 'quote' => (string) $row['q'] );
	}

	public static function same_quote( array $row, string $quote ): bool {
		return hash_equals( $row['quote'], self::hash( $quote ) );
	}

	/** A few of the oldest with each new one, so nothing needs a schedule. */
	private static function prune(): void {
		global $wpdb;
		$rows = $wpdb->get_results( // phpcs:ignore WordPress.DB
			$wpdb->prepare( "SELECT option_name, option_value FROM {$wpdb->options} WHERE option_name LIKE %s ORDER BY option_id LIMIT 50", $wpdb->esc_like( self::PREFIX ) . '%' )
		);
		foreach ( (array) $rows as $row ) {
			$value = json_decode( (string) $row->option_value, true );
			if ( ! is_array( $value ) || time() - (int) ( $value['t'] ?? 0 ) > self::KEEP ) {
				$wpdb->query( $wpdb->prepare( "DELETE FROM {$wpdb->options} WHERE option_name = %s", $row->option_name ) ); // phpcs:ignore WordPress.DB
			}
		}
	}

	private static function row( string $session, string $quote, bool $done, bool $withdrawn = false ): string {
		return (string) wp_json_encode( array( 's' => self::hash( $session ), 'q' => self::hash( $quote ), 't' => time(), 'd' => $done ? 1 : 0 ) + ( $withdrawn ? array( 'w' => 1 ) : array() ) );
	}

	/** By the key alone: a key another session holds is seen, and refused. */
	private static function name( string $key ): string {
		return self::PREFIX . hash( 'sha256', $key );
	}

	private static function hash( string $text ): string {
		return hash( 'sha256', $text );
	}
}
