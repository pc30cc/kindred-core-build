<?php
/** What the REST controllers share: WP's request and response, and the dates WooCommerce hands out. */
if ( ! class_exists( 'WC_DateTime' ) ) {
	class WC_DateTime extends DateTime {
		public function date( string $format ): string { return $this->format( $format ); }
	}
}
if ( ! class_exists( 'WP_REST_Request' ) ) {
	class WP_REST_Request {
		private $params;
		public function __construct( array $params = array() ) { $this->params = $params; }
		public function get_param( string $key ) { return $this->params[ $key ] ?? null; }
	}
}
if ( ! class_exists( 'WP_REST_Response' ) ) {
	class WP_REST_Response {
		public $data;
		public $status;
		public function __construct( $data = null, int $status = 200 ) { $this->data = $data; $this->status = $status; }
		public function get_data() { return $this->data; }
		public function get_status(): int { return $this->status; }
	}
}
