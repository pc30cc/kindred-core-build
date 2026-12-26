<?php
namespace WebYar\LiveChat;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Puts the chat on the site: the loader every install code uses, with the same
 * values (`window.__gs_id`, `window.__gs_api_base` and their data attributes),
 * loaded without holding up the page.
 */
final class Frontend {

	const HANDLE = 'webyar-live-chat';
	const LOADER = 'webyar-live-chat-loader';

	/** A link to this opens the chat; so does an address that ends with it. */
	const HASH = '#webyar-chat';

	public function register(): void {
		add_action( 'wp_enqueue_scripts', array( $this, 'enqueue' ) );
		add_filter( 'script_loader_tag', array( $this, 'tag' ), 10, 2 );
	}

	/** Whether this page shows the chat. */
	public static function is_shown(): bool {
		$settings = Settings::get();
		$shown    = '' !== $settings['workspace_id']
			&& $settings['enabled']
			&& ! ( $settings['hide_staff'] && current_user_can( 'edit_posts' ) )
			&& ! self::is_editing()
			&& PageRules::allows( $settings );
		/**
		 * The last word on whether this page shows the chat.
		 *
		 * @param bool $shown What the settings say.
		 */
		return (bool) apply_filters( 'webyar_live_chat_show', $shown );
	}

	/** A page being built or previewed inside an editor, or an AMP page, where no script of ours may run. */
	private static function is_editing(): bool {
		if ( is_customize_preview() || is_embed() ) {
			return true;
		}
		if ( function_exists( 'amp_is_request' ) && amp_is_request() ) {
			return true;
		}
		foreach ( array( 'elementor-preview', 'et_fb', 'fl_builder', 'vc_editable', 'bricks', 'ct_builder', 'brizy-edit-iframe' ) as $flag ) {
			if ( isset( $_GET[ $flag ] ) ) { // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- only its presence is read.
				return true;
			}
		}
		return false;
	}

	/**
	 * Our WooCommerce plugin, connected with its chat on, adds this loader
	 * itself and tells it which customer is signed in. Then it does so alone.
	 */
	public static function store_plugin_shows_chat(): bool {
		$store = '\WebYar\WooCommerce\Auth\CredentialStore';
		if ( ! class_exists( 'WooCommerce' ) || ! class_exists( $store ) || ! method_exists( $store, 'stored' ) || null === $store::stored() ) {
			return false;
		}
		$settings = get_option( 'webyar_wc_settings', array( 'auto_widget' => true ) );
		return ! empty( $settings['auto_widget'] );
	}

	public static function app_url(): string {
		/**
		 * The panel's address, which also serves the chat's files (self-hosted installs).
		 *
		 * @param string $url An https address.
		 */
		return untrailingslashit( esc_url_raw( (string) apply_filters( 'webyar_live_chat_app_url', Brand::APP_URL ), array( 'https' ) ) );
	}

	public static function api_url(): string {
		/**
		 * The API's address (self-hosted installs).
		 *
		 * @param string $url An https address.
		 */
		return untrailingslashit( esc_url_raw( (string) apply_filters( 'webyar_live_chat_api_url', Brand::API_URL ), array( 'https' ) ) );
	}

	public function enqueue(): void {
		if ( ! self::is_shown() ) {
			return;
		}
		$settings = Settings::get();
		$by_store = self::store_plugin_shows_chat();

		$script = 'window.__gs=window.__gs||[];';
		if ( ! $by_store ) {
			// The flag tells an install code pasted in the theme that the chat is already here.
			$script .= sprintf(
				'window.__gs_loader_injected=true;window.__gs_id=%s;window.__gs_api_base=%s;',
				self::json( $settings['workspace_id'] ),
				self::json( self::api_url() )
			);
		}
		if ( $settings['fill_visitor'] && is_user_logged_in() ) {
			$user    = wp_get_current_user();
			$script .= sprintf(
				'window.__gs.push(["identify",%s]);',
				self::json(
					array(
						'name'  => $user->display_name,
						'email' => $user->user_email,
					)
				)
			);
		}
		$script .= sprintf(
			'(function(h){function o(){window.__gs.push(["open"])}' .
			'document.addEventListener("click",function(e){var t=e.target&&e.target.closest&&e.target.closest("a[href]");' .
			'if(t&&t.getAttribute("href").slice(-h.length)===h){e.preventDefault();o()}});' .
			'if(location.hash===h)o()})(%s);',
			self::json( self::HASH )
		);

		// No file of its own: what the loader reads, and the links that open the chat.
		wp_register_script( self::HANDLE, false, array(), WEBYAR_LIVE_CHAT_VERSION, true );
		wp_add_inline_script( self::HANDLE, $script );
		wp_enqueue_script( self::HANDLE );
		if ( ! $by_store ) {
			// phpcs:ignore WordPress.WP.EnqueuedResourceParameters.MissingVersion -- the service versions this address itself.
			wp_enqueue_script( self::LOADER, self::app_url() . '/widget/loader.js', array( self::HANDLE ), null, true );
		}
	}

	/** @param mixed $value Text or a list of texts. */
	private static function json( $value ): string {
		return (string) wp_json_encode( $value, JSON_HEX_TAG | JSON_HEX_AMP | JSON_UNESCAPED_SLASHES );
	}

	/**
	 * The loader's own attributes. The last two ask Cloudflare and LiteSpeed
	 * not to rewrite the tag, from which the loader reads where it came from.
	 *
	 * @param mixed $tag    The script tag.
	 * @param mixed $handle Its handle.
	 * @return mixed
	 */
	public function tag( $tag, $handle ) {
		if ( self::LOADER !== $handle || ! is_string( $tag ) ) {
			return $tag;
		}
		$attributes = sprintf(
			'<script async data-workspace-id="%s" data-api-base="%s" data-asset-base="%s" data-cfasync="false" data-no-optimize="1" ',
			esc_attr( Settings::get()['workspace_id'] ),
			esc_attr( self::api_url() ),
			esc_attr( self::app_url() )
		);
		return preg_replace( '/<script\s/', $attributes, $tag, 1 );
	}
}
