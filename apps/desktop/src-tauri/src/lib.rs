use reqwest::Client;

mod share;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Local data mode: songs and practice history in a SQLite file in the app config folder.
    .plugin(tauri_plugin_sql::Builder::default().build())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      stream_audio_chunk,
      share::save_share_image,
      share::copy_share_image
    ])
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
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
