//! Agent requests may refresh an expired token *before* dispatch, but never replay a POST.
use reqwest::{
    Client,
    header::{HeaderName, HeaderValue},
};
use rmcp::{
    model::ClientJsonRpcMessage,
    transport::{
        auth::{AuthClient, AuthError},
        streamable_http_client::{
            StreamableHttpClient, StreamableHttpError, StreamableHttpPostResponse,
            StreamableHttpResponseLimits,
        },
    },
};
use std::{collections::HashMap, sync::Arc};
use tokio_util::sync::CancellationToken;
type Headers = HashMap<HeaderName, HeaderValue>;
type Error = StreamableHttpError<reqwest::Error>;
type Stream = futures::stream::BoxStream<'static, Result<sse_stream::Sse, sse_stream::Error>>;

#[derive(Clone)]
pub(super) struct AgentOAuth(pub AuthClient<Client>, pub CancellationToken);
impl AgentOAuth {
    async fn token(&self) -> Result<Option<String>, Error> {
        if self.1.is_cancelled() {
            return Err(AuthError::AuthorizationRequired.into());
        }
        let result = self.0.get_access_token().await;
        if matches!(result, Err(AuthError::AuthorizationRequired)) {
            self.1.cancel();
        }
        if self.1.is_cancelled() {
            return Err(AuthError::AuthorizationRequired.into());
        }
        Ok(Some(result?))
    }
    fn checked<T>(&self, result: Result<T, Error>) -> Result<T, Error> {
        if matches!(
            &result,
            Err(StreamableHttpError::AuthRequired(_) | StreamableHttpError::InsufficientScope(_))
        ) {
            self.1.cancel();
        }
        result
    }
}
impl StreamableHttpClient for AgentOAuth {
    type Error = reqwest::Error;
    async fn post_message(
        &self,
        uri: Arc<str>,
        message: ClientJsonRpcMessage,
        id: Option<Arc<str>>,
        _token: Option<String>,
        headers: Headers,
    ) -> Result<StreamableHttpPostResponse, Error> {
        self.checked(
            self.0
                .http_client
                .post_message(uri, message, id, self.token().await?, headers)
                .await,
        )
    }
    async fn post_message_with_max_sse_event_size(
        &self,
        uri: Arc<str>,
        message: ClientJsonRpcMessage,
        id: Option<Arc<str>>,
        _token: Option<String>,
        headers: Headers,
        limit: usize,
    ) -> Result<StreamableHttpPostResponse, Error> {
        self.checked(
            self.0
                .http_client
                .post_message_with_max_sse_event_size(
                    uri,
                    message,
                    id,
                    self.token().await?,
                    headers,
                    limit,
                )
                .await,
        )
    }
    async fn post_message_with_response_limits(
        &self,
        uri: Arc<str>,
        message: ClientJsonRpcMessage,
        id: Option<Arc<str>>,
        _token: Option<String>,
        headers: Headers,
        limits: StreamableHttpResponseLimits,
    ) -> Result<StreamableHttpPostResponse, Error> {
        self.checked(
            self.0
                .http_client
                .post_message_with_response_limits(
                    uri,
                    message,
                    id,
                    self.token().await?,
                    headers,
                    limits,
                )
                .await,
        )
    }
    async fn delete_session(
        &self,
        uri: Arc<str>,
        id: Arc<str>,
        _token: Option<String>,
        headers: Headers,
    ) -> Result<(), Error> {
        self.checked(
            self.0
                .http_client
                .delete_session(uri, id, self.token().await?, headers)
                .await,
        )
    }
    async fn get_stream(
        &self,
        uri: Arc<str>,
        id: Option<Arc<str>>,
        last: Option<String>,
        _token: Option<String>,
        headers: Headers,
    ) -> Result<Stream, Error> {
        self.checked(
            self.0
                .http_client
                .get_stream(uri, id, last, self.token().await?, headers)
                .await,
        )
    }
    async fn get_stream_with_max_sse_event_size(
        &self,
        uri: Arc<str>,
        id: Option<Arc<str>>,
        last: Option<String>,
        _token: Option<String>,
        headers: Headers,
        limit: usize,
    ) -> Result<Stream, Error> {
        self.checked(
            self.0
                .http_client
                .get_stream_with_max_sse_event_size(
                    uri,
                    id,
                    last,
                    self.token().await?,
                    headers,
                    limit,
                )
                .await,
        )
    }
}
