<?php
namespace WebYar\WooCommerce\Auth;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Local installation credential storage.
 *
 * Never autoloaded (spec §9), never returned through REST, never logged,
 * never embedded in HTML/JS/widget config. Encrypted at rest with a key
 * DERIVED from WordPress's own salts (AUTH_KEY/SECURE_AUTH_KEY or the
 * `secret` option as a last resort) — this repo audited for a reusable
 * secure-storage abstraction and found none in the WordPress plugin
 * environment, so this is the canonical wrapper for this plugin only.
 */
final class CredentialStore {

	private const OPTION_KEY = 'webyar_wc_installation';

	/**
	 * @param array{
	 *   installation_id: string,
	 *   workspace_id: string,
	 *   connection_id: string,
	 *   store_id: string,
	 *   protocol_version: string,
	 *   installation_secret: string,
	 *   capabilities: string[],
	 *   approved_origin: string,
	 *   created_at: int,
	 *   rotated_at: int|null
	 * } $data
	 */
	public static function save( array $data ): void {
		$data['installation_secret'] = self::encrypt( $data['installation_secret'] );
		// Copying a site replaces its address wherever the database spells it,
		// so the connected one is also kept in a form such a replacement leaves.
		$data['address_b64'] = base64_encode( (string) ( $data['approved_origin'] ?? '' ) ); // phpcs:ignore
		update_option( self::OPTION_KEY, $data, false ); // autoload = false
	}

	/**
	 * The credential this site may speak with, or null when it has none: not
	 * connected, not readable, or the connection belongs to a shop at another
	 * address (a copy of the database is a copy of the credential, too).
	 */
	public static function get(): ?array {
		$data = self::stored();
		if ( null === $data || ! self::belongs_here( $data ) ) {
			return null;
		}
		if ( ! isset( $data['address_b64'] ) ) {
			self::save( $data ); // connected by a build before 1.2.7
		}
		return $data;
	}

	/** The address the stored connection belongs to, when that is not this site; else null. */
	public static function connected_elsewhere(): ?string {
		$data = self::stored();
		return null === $data || self::belongs_here( $data ) ? null : self::connected_address( $data );
	}

	private static function connected_address( array $data ): string {
		$kept = base64_decode( (string) ( $data['address_b64'] ?? '' ), true ); // phpcs:ignore
		return $kept ? $kept : (string) ( $data['approved_origin'] ?? '' );
	}

	/**
	 * This site's own address, as the site was set up. Not home_url(): a
	 * multilingual plugin answers that per language.
	 */
	public static function site_address(): string {
		return (string) get_option( 'home', '' );
	}

	/** Is this the site the connection was made at? http or https, and a leading www, do not matter. */
	private static function belongs_here( array $data ): bool {
		$connected = self::connected_address( $data );
		$current   = self::site_address();
		$a         = self::host_and_path( $connected );
		$b         = self::host_and_path( $current );
		// Nothing recorded, or nothing to compare it with: as connected. The
		// recorded address may be a language folder of the site; the site may
		// not be a folder of the recorded one (example.com/staging).
		$here = null === $a || null === $b || ( $a[0] === $b[0] && 0 === strpos( $a[1], $b[1] ) );

		/**
		 * For a shop that answers at several addresses of its own.
		 *
		 * @param bool   $here
		 * @param string $connected the address the shop was connected at
		 * @param string $current   this site's address
		 */
		return (bool) apply_filters( 'webyar_commerce_is_connected_site', $here, $connected, $current );
	}

	/** @return array{0:string,1:string}|null `host[:port]` and the path with its closing slash */
	private static function host_and_path( string $address ): ?array {
		$parts = wp_parse_url( trim( $address ) );
		if ( ! is_array( $parts ) || empty( $parts['host'] ) ) {
			return null;
		}
		$host = (string) preg_replace( '/^www\./', '', strtolower( (string) $parts['host'] ) );
		$port = (int) ( $parts['port'] ?? 0 );
		if ( $port && 80 !== $port && 443 !== $port ) {
			$host .= ':' . $port;
		}
		return array( $host, untrailingslashit( (string) ( $parts['path'] ?? '' ) ) . '/' );
	}

	/** What pairing stored, whichever site this is. Only what is not said for the shop may use it. */
	public static function stored(): ?array {
		$data = get_option( self::OPTION_KEY, null );
		if ( ! is_array( $data ) || empty( $data['installation_secret'] ) ) {
			return null;
		}
		$decrypted = self::decrypt( $data['installation_secret'] );
		if ( null === $decrypted ) {
			return null; // fail closed — never operate on an unreadable credential
		}
		$data['installation_secret'] = $decrypted;
		return $data;
	}

	public static function get_installation_id(): ?string {
		$data = get_option( self::OPTION_KEY, null );
		return is_array( $data ) ? ( $data['installation_id'] ?? null ) : null;
	}

	public static function is_connected(): bool {
		return null !== self::get();
	}

	public static function clear(): void {
		delete_option( self::OPTION_KEY );
	}

	// ── Key derivation & AEAD ───────────────────────────────────────────

	private static function derive_key(): string {
		$material = '';
		foreach ( array( 'AUTH_KEY', 'SECURE_AUTH_KEY', 'LOGGED_IN_KEY' ) as $const ) {
			if ( defined( $const ) ) {
				$material .= constant( $const );
			}
		}
		if ( '' === $material ) {
			// Last-resort fallback for an install missing unique salts
			// (rare, but must never fatal). Still per-site: `siteurl` is
			// folded in so two installs can never derive the same key.
			$material = (string) get_option( 'siteurl', 'webyar-fallback' );
		}
		return hash( 'sha256', 'webyar-wc-credential-store:' . $material, true );
	}

	private static function encrypt( string $plaintext ): string {
		$key   = self::derive_key();
		$nonce = random_bytes( 12 );
		if ( function_exists( 'openssl_encrypt' ) ) {
			$tag        = '';
			$ciphertext = openssl_encrypt( $plaintext, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $nonce, $tag );
			return base64_encode( $nonce . $tag . $ciphertext ); // phpcs:ignore
		}
		// No OpenSSL — extremely rare on a modern PHP build, but the
		// requirement is to never crash: XOR-obfuscate rather than store
		// plaintext, and mark it so decrypt() knows the format.
		return 'x1:' . base64_encode( $nonce . ( $plaintext ^ str_pad( '', strlen( $plaintext ), $key ) ) ); // phpcs:ignore
	}

	private static function decrypt( string $encoded ): ?string {
		$key = self::derive_key();
		if ( 0 === strpos( $encoded, 'x1:' ) ) {
			$raw   = base64_decode( substr( $encoded, 3 ) ); // phpcs:ignore
			$nonce = substr( $raw, 0, 12 );
			$body  = substr( $raw, 12 );
			return $body ^ str_pad( '', strlen( $body ), $key );
		}
		$raw = base64_decode( $encoded ); // phpcs:ignore
		if ( false === $raw || strlen( $raw ) < 28 ) {
			return null;
		}
		$nonce      = substr( $raw, 0, 12 );
		$tag        = substr( $raw, 12, 16 );
		$ciphertext = substr( $raw, 28 );
		$plaintext  = openssl_decrypt( $ciphertext, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $nonce, $tag );
		return false === $plaintext ? null : $plaintext;
	}
}
