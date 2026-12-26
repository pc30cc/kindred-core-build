<?php
namespace WebYar\LiveChat;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/** Whether the chat belongs on the page being shown. */
final class PageRules {

	public static function allows( array $settings ): bool {
		if ( 'all' === $settings['scope'] ) {
			return true;
		}
		$chosen = self::is_chosen( $settings );
		return 'only' === $settings['scope'] ? $chosen : ! $chosen;
	}

	private static function is_chosen( array $settings ): bool {
		foreach ( $settings['kinds'] as $kind ) {
			if ( self::is_kind( $kind ) ) {
				return true;
			}
		}
		// The blog's own page and the shop are lists to WordPress, but they are pages of the site's.
		if ( function_exists( 'is_shop' ) && is_shop() ) {
			$page = (int) wc_get_page_id( 'shop' );
		} else {
			$page = is_page() || is_home() ? (int) get_queried_object_id() : 0;
		}
		if ( $page && in_array( $page, $settings['pages'], true ) ) {
			return true;
		}
		$uri = isset( $_SERVER['REQUEST_URI'] ) ? esc_url_raw( wp_unslash( $_SERVER['REQUEST_URI'] ) ) : '/';
		if ( self::matches( $uri, $settings['paths'] ) ) {
			return true;
		}
		// A site in a folder (/blog): its addresses may be written without it.
		$path = self::normalize( $uri );
		$home = self::home_path();
		return '/' !== $home && 0 === strpos( $path . '/', $home . '/' )
			&& self::matches( '/' . ltrim( substr( $path, strlen( $home ) ), '/' ), $settings['paths'] );
	}

	/** The site's own folder; '/' when it has none. */
	public static function home_path(): string {
		return self::normalize( '/' . ltrim( (string) wp_parse_url( home_url( '/' ), PHP_URL_PATH ), '/' ) );
	}

	private static function is_kind( string $kind ): bool {
		switch ( $kind ) {
			case 'front':
				return is_front_page();
			case 'posts':
				return is_singular( 'post' ) || is_home() || is_category() || is_tag() || is_author() || is_date();
			case 'shop':
				return function_exists( 'is_woocommerce' ) && is_woocommerce();
			case 'checkout':
				return function_exists( 'is_checkout' ) && ( is_checkout() || is_cart() || is_account_page() );
		}
		return false;
	}

	/** A typed address without this site's own host, when it was written without https:// (example.com/page). */
	public static function without_own_host( string $address ): string {
		$address = trim( $address );
		$host    = preg_replace( '/^www\./i', '', (string) wp_parse_url( home_url(), PHP_URL_HOST ) );
		if ( '' === $host ) {
			return $address;
		}
		$rest = preg_replace( '~^(?:www\.)?' . preg_quote( $host, '~' ) . '(?::\d+)?(?=[/?#]|$)~i', '', $address, 1, $found );
		if ( ! $found ) {
			return $address;
		}
		return '' === $rest ? '/' : (string) $rest;
	}

	/**
	 * An address as it is compared: its path only, readable (not %-encoded),
	 * lower case and without a last slash. '' when there is none.
	 */
	public static function normalize( string $address ): string {
		$address = trim( $address );
		if ( '' === $address ) {
			return '';
		}
		$path = preg_replace( '#^[a-z][a-z0-9+.-]*://[^/?\#]*#i', '', $address );
		$path = rawurldecode( (string) preg_replace( '/[?#].*$/s', '', (string) $path ) );
		$path = trim( (string) preg_replace( '/[\x00-\x1F\x7F<>"]/', '', wp_check_invalid_utf8( $path ) ) );
		$path = '/' . ltrim( $path, '/' );
		$path = function_exists( 'mb_strtolower' ) ? mb_strtolower( $path, 'UTF-8' ) : strtolower( $path );
		return '/' === $path ? $path : rtrim( $path, '/' );
	}

	/** `*` stands for any text: /shop/* is the folder's own page and all below it. */
	public static function matches( string $uri, string $paths ): bool {
		$path = self::normalize( $uri );
		foreach ( explode( "\n", $paths ) as $rule ) {
			if ( '' === $rule ) {
				continue;
			}
			if ( '/*' === substr( $rule, -2 ) && substr( $rule, 0, -2 ) === $path ) {
				return true;
			}
			$pattern = str_replace( '\*', '.*', preg_quote( $rule, '~' ) );
			if ( preg_match( '~^' . $pattern . '$~su', $path ) ) {
				return true;
			}
		}
		return false;
	}
}
