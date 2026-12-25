<?php
namespace WebYar\WooCommerce\Events;

use WebYar\WooCommerce\Auth\CredentialStore;
use WebYar\WooCommerce\Support\Logger;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Background outbound delivery via WooCommerce's own Action Scheduler
 * (spec §15) — no second queue framework is invented. Enqueuing NEVER
 * makes a network call itself; it only schedules a job and returns, so a
 * `save_post`/checkout-adjacent hook is never slowed down by Web Yar.
 */
final class EventQueue {

	public const HOOK  = 'webyar_wc_deliver_event';
	public const GROUP = 'webyar-wc';

	/**
	 * @param string                   $type      e.g. 'product.updated'
	 * @param string                   $entity_id
	 * @param string                   $entity_version ISO-8601 UTC — used for out-of-order protection on the Web Yar side
	 * @param array<string,mixed>|null $payload   a few fields at most, never raw postmeta. Null for what the shop
	 *                                            shows of a product: a queued job has room for 8,000 characters and
	 *                                            a product can need more, so EventDelivery reads it when it sends.
	 */
	public static function enqueue( string $type, string $entity_id, string $entity_version, ?array $payload = null ): void {
		if ( null === CredentialStore::get() ) {
			return; // not connected, or a copy of the connected shop: nobody to tell
		}

		$event = array(
			'event_id'         => wp_generate_uuid4(),
			'type'              => $type,
			'entity_id'         => $entity_id,
			'entity_version'    => $entity_version,
			'occurred_at'       => gmdate( 'c' ),
			'protocol_version'  => defined( 'WEBYAR_WC_PROTOCOL_VERSION' ) ? WEBYAR_WC_PROTOCOL_VERSION : 'webyar-commerce/1',
		);
		if ( null !== $payload ) {
			$event['payload'] = $payload;
		}
		self::schedule( $event, 1 );
	}

	/**
	 * Hands one delivery to Action Scheduler, which ships inside WooCommerce.
	 * Whatever it says (a refusal throws in some versions and answers 0 in
	 * others), it never reaches the save or the checkout this runs in.
	 */
	public static function schedule( array $event, int $attempt, int $delay = 0 ): void {
		if ( ! function_exists( 'as_schedule_single_action' ) ) {
			return;
		}
		$refusal = 'not stored';
		try {
			if ( as_schedule_single_action( time() + $delay, self::HOOK, array( 'event' => $event, 'attempt' => $attempt ), self::GROUP ) ) {
				return;
			}
		} catch ( \Throwable $e ) {
			$refusal = $e->getMessage();
		}
		Logger::error( 'event not queued', array( 'event_id' => $event['event_id'] ?? null, 'type' => $event['type'] ?? null, 'reason' => $refusal ) );
	}

	public static function cancel_all(): void {
		if ( function_exists( 'as_unschedule_all_actions' ) ) {
			// Hook only — NOT ( hook, array(), group ). Given both a hook and
			// a group with empty $args, Action Scheduler falls through to a
			// loop that matches only actions whose args are exactly array().
			// Every job this queue schedules carries `event` + `attempt`, so
			// that form cancels nothing and the queue stays armed after a
			// disconnect. Passing the hook alone cancels by hook regardless
			// of args, which is what this method promises.
			as_unschedule_all_actions( self::HOOK );
		}
	}
}
