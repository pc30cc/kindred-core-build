<?php
namespace WebYar\WooCommerce\Events;

use WebYar\WooCommerce\Auth\CredentialStore;
use WebYar\WooCommerce\Auth\RequestSigner;
use WebYar\WooCommerce\Auth\PairingService;
use WebYar\WooCommerce\Commerce\ProductReader;
use WebYar\WooCommerce\Support\Logger;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Action Scheduler callback — signs and delivers ONE event. Bounded
 * exponential backoff, retries only retryable failures, dead-letters
 * permanent ones (spec §17). Runs entirely off the customer-facing request
 * path.
 */
final class EventDelivery {

	private const MAX_ATTEMPTS = 6;

	/** Web Yar takes a body of 256 KB; a product that says more than this is told in part, and whole by the sync. */
	private const MAX_PAYLOAD_BYTES = 200000;

	/** Set when Web Yar refuses to believe a signed request; `reason` is a REFUSED_* below. Read by the settings screen. */
	public const AUTH_ERROR_OPTION = 'webyar_wc_auth_error';

	/** Web Yar does not accept the credential: the store has to be connected again. */
	public const REFUSED_CREDENTIAL = 'credential';
	/** This server's clock is off, so its signatures are out of date: the connection itself is fine. */
	public const REFUSED_CLOCK = 'clock';
	/** Web Yar has seen this very request, which says nothing about the store. */
	public const REFUSED_REPLAY = 'replay';

	public static function clear_auth_error(): void {
		delete_option( self::AUTH_ERROR_OPTION );
	}

	/**
	 * Why Web Yar refused to believe a signed request, by the reason it names
	 * (its status alone is 400 or 401 for any of them), or null when the
	 * answer is about something else. What the owner has to act on is kept for
	 * the settings screen.
	 *
	 * @param array|\WP_Error $response
	 */
	public static function refusal( $response ): ?string {
		$status = (int) wp_remote_retrieve_response_code( $response );
		$body   = json_decode( (string) wp_remote_retrieve_body( $response ), true );
		$error  = is_array( $body ) ? ( $body['error'] ?? null ) : null;
		if ( 'replay' === $error ) {
			return self::REFUSED_REPLAY;
		}
		if ( 'clock_skew' === $error ) {
			$reason = self::REFUSED_CLOCK;
		} elseif ( 'bad_signature' === $error || 401 === $status || 403 === $status ) {
			$reason = self::REFUSED_CREDENTIAL;
		} else {
			return null;
		}
		update_option( self::AUTH_ERROR_OPTION, array( 'reason' => $reason, 'status' => $status, 'at' => gmdate( 'c' ) ), false );
		return $reason;
	}

	/** What the owner can do about REFUSED_CLOCK. The time is this server's, to hold against a watch. */
	public static function clock_message(): string {
		return sprintf(
			/* translators: %s: this server's date and time, in UTC */
			__( 'WebYar did not accept the last request because this server’s clock is off: it says %s (UTC). Ask your hosting provider to correct it. The store stays connected; there is no need to connect it again.', 'webyar-woocommerce' ),
			gmdate( 'Y-m-d H:i' )
		);
	}

	public function register(): void {
		add_action( EventQueue::HOOK, array( $this, 'handle' ), 10, 2 );
	}

	public function handle( array $event, int $attempt = 1 ): void {
		$credential = CredentialStore::get();
		if ( null === $credential ) {
			Logger::warning( 'event delivery skipped — not connected', array( 'event_id' => $event['event_id'] ?? null ) );
			return; // no dead-letter needed: reconnecting re-syncs state anyway
		}

		$complete = self::complete( $event );
		if ( null === $complete ) {
			return;
		}
		$body    = wp_json_encode( $complete );
		$path    = '/api/commerce/events';
		$headers = RequestSigner::build_headers( $credential['installation_secret'], $credential['installation_id'], 'POST', $path, $body );

		$response = wp_remote_post(
			trailingslashit( PairingService::api_base_url() ) . 'api/commerce/events',
			array(
				'timeout' => 8,
				'headers' => $headers,
				'body'    => $body,
			)
		);

		if ( is_wp_error( $response ) ) {
			$this->retry_or_dead_letter( $event, $attempt, 'network_error' );
			return;
		}

		$status = wp_remote_retrieve_response_code( $response );

		if ( $status >= 200 && $status < 300 ) {
			self::clear_auth_error(); // a delivery that lands proves the credential is good again
			return; // delivered — Web Yar's own idempotency ledger handles dedupe on its side
		}

		// A dropped event with no trace anywhere is how a rotated or revoked
		// credential turns into a store that still reads "connected" in wp-admin
		// while every event is silently discarded.
		$refusal = self::refusal( $response );
		if ( self::REFUSED_CLOCK === $refusal || self::REFUSED_REPLAY === $refusal ) {
			$this->retry_or_dead_letter( $event, $attempt, $refusal ); // signed anew, it can be accepted
			return;
		}

		// Never retry a permanent rejection indefinitely (spec §17).
		if ( in_array( $status, array( 400, 401, 403, 404, 422 ), true ) ) {
			Logger::error( 'event delivery permanently rejected', array( 'event_id' => $event['event_id'] ?? null, 'status' => $status ) );
			$this->record_dead_letter( $event, 'http_' . $status );
			return; // dead — surfaced in diagnostics, not retried
		}

		$this->retry_or_dead_letter( $event, $attempt, 'http_' . $status );
	}

	/**
	 * The event as it is sent. One about a product is queued by its name alone
	 * (EventQueue::enqueue()) and says what the shop shows as it leaves. Null
	 * when that is nothing any more: the product was deleted or taken off the
	 * shop meanwhile, which has an event of its own.
	 */
	private static function complete( array $event ): ?array {
		if ( isset( $event['payload'] ) ) {
			return $event; // a removal, an order, or queued by a build before 1.2.7
		}
		$product = wc_get_product( (int) ( $event['entity_id'] ?? 0 ) );
		if ( ! $product instanceof \WC_Product || ! ProductReader::is_public( $product ) ) {
			return null;
		}
		if ( $product instanceof \WC_Product_Variation ) {
			$payload                      = ProductReader::variant_to_canonical( $product );
			$payload['parentExternalId']  = (string) $product->get_parent_id();
			$payload['variantExternalId'] = (string) $product->get_id();
		} else {
			$payload = self::bounded( ProductReader::to_canonical( $product ) );
		}
		// The version it was queued with can be the later one: a product that was
		// published by a status change keeps the date of its last edit.
		if ( strtotime( (string) $event['entity_version'] ) > strtotime( (string) ( $payload['updatedAt'] ?? '' ) ) ) {
			$payload['updatedAt'] = $event['entity_version'];
		}
		$event['entity_version'] = $payload['updatedAt'];
		$event['payload']        = $payload;
		return $event;
	}

	private static function bounded( array $payload ): array {
		if ( strlen( (string) wp_json_encode( $payload ) ) > self::MAX_PAYLOAD_BYTES && is_array( $payload['variants'] ?? null ) ) {
			$payload['variants'] = array_slice( $payload['variants'], 0, 20 );
		}
		return $payload;
	}

	private function retry_or_dead_letter( array $event, int $attempt, string $reason ): void {
		if ( $attempt >= self::MAX_ATTEMPTS ) {
			Logger::error( 'event delivery dead-lettered', array( 'event_id' => $event['event_id'] ?? null, 'reason' => $reason ) );
			$this->record_dead_letter( $event, $reason );
			return;
		}

		$delay = min( 3600, (int) ( 30 * ( 2 ** ( $attempt - 1 ) ) ) ); // 30s, 60s, 120s, 240s, 480s, capped at 1h
		EventQueue::schedule( $event, $attempt + 1, $delay );
	}

	/** Admin diagnostics — safe metadata only, no PII/secrets (spec §17). */
	private function record_dead_letter( array $event, string $reason ): void {
		$dead_letters   = get_option( 'webyar_wc_dead_letters', array() );
		$dead_letters[] = array(
			'event_id' => $event['event_id'] ?? null,
			'type'     => $event['type'] ?? null,
			'reason'   => $reason,
			'at'       => gmdate( 'c' ),
		);
		update_option( 'webyar_wc_dead_letters', array_slice( $dead_letters, -50 ), false );
	}
}
