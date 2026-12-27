<?php
namespace WebYar\LiveChat;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * The plugin's one option, and the only place its values are read or cleaned.
 */
final class Settings {

	const OPTION = 'webyar_live_chat';
	const GROUP  = 'webyar_live_chat';

	const SCOPES = array( 'all', 'only', 'except' );
	const KINDS  = array( 'front', 'posts', 'shop', 'checkout' );

	const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

	public static function defaults(): array {
		return array(
			'workspace_id' => '',
			'enabled'      => true,
			'scope'        => 'all',
			'kinds'        => array(),
			'pages'        => array(),
			'paths'        => '',
			'hide_staff'   => false,
			'fill_visitor' => false,
		);
	}

	public static function get(): array {
		$stored = get_option( self::OPTION, array() );
		return array_merge( self::defaults(), is_array( $stored ) ? $stored : array() );
	}

	/**
	 * The workspace id in what was pasted: the id itself, or the whole install
	 * code. Only the id is taken from the code, never an address: the script's
	 * address is the plugin's own.
	 */
	public static function find_workspace_id( string $raw ): string {
		$raw = strtolower( trim( $raw ) );
		if ( preg_match( '/^' . self::UUID . '$/', $raw ) ) {
			return $raw;
		}
		if ( preg_match( '/(?:data-workspace-id|__gs_id)\s*=\s*\\\\?["\'](' . self::UUID . ')/', $raw, $found ) ) {
			return $found[1];
		}
		return '';
	}

	/**
	 * Cleans what a form of the settings page sends. Each form names its part
	 * and changes that part only. WordPress also calls this with a complete
	 * value (its first save does so twice), which names none.
	 *
	 * @param mixed $input The posted or stored value.
	 */
	public static function sanitize( $input ): array {
		$input = is_array( $input ) ? $input : array();
		$part  = isset( $input['part'] ) && is_string( $input['part'] ) ? $input['part'] : '';
		if ( '' === $part ) {
			$all                 = array_merge( self::defaults(), $input );
			$clean               = self::clean_display( $all );
			$clean['enabled']    = ! empty( $all['enabled'] );
			$clean['workspace_id'] = self::find_workspace_id( self::text( $all['workspace_id'] ) );
			return array_merge( self::defaults(), $clean );
		}

		$now = self::get();
		if ( 'connect' === $part ) {
			$id = self::find_workspace_id( self::text( $input['workspace_id'] ?? '' ) );
			if ( '' === $id ) {
				add_settings_error(
					self::OPTION,
					'workspace_id',
					__( 'That is not a workspace ID. Copy it from Settings → Setup & Integrations in your WebYar panel, or paste the whole install code.', 'webyar' )
				);
				return $now;
			}
			$now['workspace_id'] = $id;
			$now['enabled']      = true;
			delete_transient( Status::TRANSIENT );
		} elseif ( 'disconnect' === $part ) {
			$now['workspace_id'] = '';
			delete_transient( Status::TRANSIENT );
		} elseif ( 'power' === $part ) {
			$now['enabled'] = ! empty( $input['enabled'] );
		} elseif ( 'display' === $part ) {
			$now = array_merge( $now, self::clean_display( $input ) );
		}
		return $now;
	}

	private static function clean_display( array $input ): array {
		$scope = self::text( $input['scope'] ?? '' );
		$kinds = isset( $input['kinds'] ) && is_array( $input['kinds'] ) ? $input['kinds'] : array();
		$pages = isset( $input['pages'] ) && is_array( $input['pages'] ) ? $input['pages'] : array();
		$paths = array();
		// Not \R: without /u it also cuts at the byte 0x85, which is half of the letter م.
		foreach ( preg_split( '/\r\n|\r|\n/', self::text( $input['paths'] ?? '' ) ) as $line ) {
			$line = PageRules::without_own_host( $line );
			$path = PageRules::normalize( $line );
			if ( false !== strpos( $line, '?' ) && in_array( $path, array( '/', PageRules::home_path() ), true ) ) {
				// /?page_id=12 names its page in what a rule does not compare: kept, it would stand for the home page.
				add_settings_error(
					self::OPTION,
					'paths',
					sprintf(
						/* translators: %s: the address that was typed. */
						__( '“%s” was left out: an address that names its page after a “?” cannot be used here. Choose the page from the list of pages. The rest is saved.', 'webyar' ),
						esc_html( trim( $line ) )
					)
				);
				continue;
			}
			if ( '' !== $path ) {
				$paths[] = $path;
			}
		}
		return array(
			'scope'        => in_array( $scope, self::SCOPES, true ) ? $scope : 'all',
			'kinds'        => array_values( array_intersect( self::KINDS, $kinds ) ),
			'pages'        => array_values( array_unique( array_filter( array_map( 'absint', $pages ) ) ) ),
			'paths'        => implode( "\n", array_slice( array_unique( $paths ), 0, 200 ) ),
			'hide_staff'   => ! empty( $input['hide_staff'] ),
			'fill_visitor' => ! empty( $input['fill_visitor'] ),
		);
	}

	/** @param mixed $value Posted value. */
	private static function text( $value ): string {
		return is_string( $value ) ? $value : '';
	}
}
