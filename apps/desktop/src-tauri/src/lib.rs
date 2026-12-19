use reqwest::Client;

pub mod recording;
mod share;
mod song_audio;
mod tone;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Local data mode: songs and practice history in a SQLite file in the app config folder.
    .plugin(tauri_plugin_sql::Builder::default().build())
    .manage(recording::commands::RecordingState::default())
    .manage(tone::ToneServer::default())
    .manage(song_audio::SongAudioState::default())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      // Practice recordings the user did not keep expire after 24 hours.
      recording::commands::delete_stale_on_startup(app.handle());
      // Gitar Tonu runs inside RiffStreak (Guitar Tone page).
      tone::start(&app.state::<tone::ToneServer>());
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      stream_audio_chunk,
      share::save_share_image,
      share::copy_share_image,
      recording::commands::recording_support,
      recording::commands::recording_request_permission,
      recording::commands::recording_open_privacy_settings,
      recording::commands::recording_start,
      recording::commands::recording_status,
      recording::commands::recording_stop,
      recording::commands::recording_keep,
      recording::commands::recording_list,
      recording::commands::recording_audio,
      recording::commands::recording_take_audio,
      recording::commands::recording_replace_backing,
      recording::commands::recording_reveal,
      recording::commands::recording_delete,
      song_audio::song_audio_tools,
      song_audio::song_audio_info,
      song_audio::song_audio_search,
      song_audio::song_audio_prepare,
      song_audio::song_audio_file,
      song_audio::song_audio_mix,
      song_audio::song_audio_segment,
      song_audio::song_audio_delete
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      if let tauri::RunEvent::Exit = event {
        tone::stop(&app.state::<tone::ToneServer>());
      }
    });
}

#[tauri::command]
async fn stream_audio_chunk(buffer: Vec<f32>, session_id: String) -> Result<serde_json::Value, String> {
    let client = Client::new();
    
    let bytes: &[u8] = bytemuck::cast_slice(&buffer);

    let res = client.post("http://localhost:8000/api/audio/analyze")
        .header("X-Session-ID", session_id)
        .header("Content-Type", "application/octet-stream")
        .body(bytes.to_vec())
        .send()
        .await;

    match res {
        Ok(response) => {
            if response.status().is_success() {
                response.json::<serde_json::Value>().await.map_err(|e| e.to_string())
            } else {
                Err(format!("Server returned error: {}", response.status()))
            }
        },
        Err(e) => Err(e.to_string()),
    }
}
