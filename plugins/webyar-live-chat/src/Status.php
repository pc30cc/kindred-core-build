<?php
namespace WebYar\LiveChat;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Asks the service what the chat's own script asks when a visitor opens a
 * page: does this workspace exist, is its chat on, may it run on this site.
 */
final class Status {

	const TRANSIENT = 'webyar_live_chat_status';

	/** ok | not_found | off | no_chat | domain | unreachable */
	public static function check(): string {
		$status = self::ask();
		set_transient( self::TRANSIENT, $status, 5 * MINUTE_IN_SECONDS );
		return $status;
	}

	/** The last answer, while it is fresh; '' otherwise. */
	public static function last(): string {
		return (string) get_transient( self::TRANSIENT );
	}

	private static function ask(): string {
		$response = wp_remote_post(
			Frontend::api_url() . '/api/widget/bootstrap',
			array(
				'timeout' => 10,
				'headers' => array(
					'Content-Type' => 'application/json',
					'Origin'       => self::origin(),
				),
				'body'    => wp_json_encode(
					array(
						'workspace_id'   => Settings::get()['workspace_id'],
						'include_config' => true,
					)
				),
			)
		);
		if ( is_wp_error( $response ) ) {
			return 'unreachable';
		}
		$body = json_decode( wp_remote_retrieve_body( $response ), true );
		return self::read( (int) wp_remote_retrieve_response_code( $response ), is_array( $body ) ? $body : array() );
	}

	/** Only an answer of the service's own is taken for one: a proxy's 403 or 404 says nothing of the workspace. */
	public static function read( int $code, array $body ): string {
		if ( 404 === $code && ! empty( $body['disabled'] ) ) {
			return 'not_found';
		}
		if ( 403 === $code && 'ORIGIN_DENIED' === ( $body['code'] ?? '' ) ) {
			return 'domain';
		}
		if ( 200 === $code && ! empty( $body['disabled'] ) ) {
			return 'off';
		}
		if ( 200 === $code && ! empty( $body['session_token'] ) ) {
			return false === ( $body['config']['features']['chat'] ?? true ) ? 'no_chat' : 'ok';
		}
		return 'unreachable';
	}

	/** The site's address as a browser names it: no path. */
	public static function origin(): string {
		$home = wp_parse_url( home_url() );
		$port = isset( $home['port'] ) ? ':' . $home['port'] : '';
		return ( $home['scheme'] ?? 'https' ) . '://' . ( $home['host'] ?? '' ) . $port;
	}
}
