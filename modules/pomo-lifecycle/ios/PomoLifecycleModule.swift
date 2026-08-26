import ExpoModulesCore
import Foundation
import UIKit

private let exitRequestDefaultsKey = "vouch_pomo_exit_request_v1"

private struct PomoExitRequest: Codable {
  let supabaseUrl: String
  let supabaseAnonKey: String
  let accessToken: String
  let refreshToken: String
  let sessionId: String
  let userId: String
  let ownerInstanceId: String
}

private struct PomoExitRequestInput: Record {
  @Field var supabaseUrl: String
  @Field var supabaseAnonKey: String
  @Field var accessToken: String
  @Field var refreshToken: String
  @Field var sessionId: String
  @Field var userId: String
  @Field var ownerInstanceId: String
}

public enum PomoLifecycleExitRequest {
  private static func perform(_ request: URLRequest) -> (Data?, Int?) {
    let finished = DispatchSemaphore(value: 0)
    var responseData: Data?
    var responseStatus: Int?
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 2
    let session = URLSession(configuration: configuration)
    session.dataTask(with: request) { data, response, _ in
      responseData = data
      responseStatus = (response as? HTTPURLResponse)?.statusCode
      finished.signal()
    }.resume()
    _ = finished.wait(timeout: .now() + 2)
    session.invalidateAndCancel()
    return (responseData, responseStatus)
  }

  private static func tokenNeedsRefresh(_ token: String) -> Bool {
    let parts = token.split(separator: ".")
    guard parts.count > 1 else { return true }
    var payload = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
    guard
      let data = Data(base64Encoded: payload),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let expiry = json["exp"] as? TimeInterval
    else {
      return true
    }
    return expiry <= Date().timeIntervalSince1970 + 30
  }

  private static func refreshedAccessToken(for armed: PomoExitRequest) -> String? {
    guard var components = URLComponents(string: armed.supabaseUrl + "/auth/v1/token") else { return nil }
    components.queryItems = [URLQueryItem(name: "grant_type", value: "refresh_token")]
    guard let url = components.url else { return nil }

    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.timeoutInterval = 2
    request.setValue(armed.supabaseAnonKey, forHTTPHeaderField: "apikey")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONSerialization.data(withJSONObject: ["refresh_token": armed.refreshToken])
    let (data, status) = perform(request)
    guard
      status == 200,
      let data,
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      return nil
    }
    return json["access_token"] as? String
  }

  public static func sendIfArmed() {
    guard
      let data = UserDefaults.standard.data(forKey: exitRequestDefaultsKey),
      let armed = try? JSONDecoder().decode(PomoExitRequest.self, from: data),
      var components = URLComponents(string: armed.supabaseUrl + "/rest/v1/pomo_sessions")
    else {
      return
    }

    components.queryItems = [
      URLQueryItem(name: "id", value: "eq.\(armed.sessionId)"),
      URLQueryItem(name: "user_id", value: "eq.\(armed.userId)"),
      URLQueryItem(name: "owner_user_client_instance_id", value: "eq.\(armed.ownerInstanceId)"),
      URLQueryItem(name: "status", value: "in.(ACTIVE,PAUSED)")
    ]
    guard let url = components.url else { return }

    var request = URLRequest(url: url)
    request.httpMethod = "PATCH"
    request.timeoutInterval = 2
    request.setValue(armed.supabaseAnonKey, forHTTPHeaderField: "apikey")
    let accessToken = tokenNeedsRefresh(armed.accessToken)
      ? (refreshedAccessToken(for: armed) ?? armed.accessToken)
      : armed.accessToken
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("return=minimal", forHTTPHeaderField: "Prefer")
    let now = ISO8601DateFormatter().string(from: Date())
    request.httpBody = try? JSONSerialization.data(withJSONObject: [
      "owner_heartbeat_at": now,
      "close_requested_at": now
    ])

    _ = perform(request)
  }
}

public final class PomoLifecycleAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func applicationWillTerminate(_ application: UIApplication) {
    PomoLifecycleExitRequest.sendIfArmed()
  }
}

public final class PomoLifecycleModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PomoLifecycle")

    AsyncFunction("armExitRequestAsync") { (input: PomoExitRequestInput) in
      let request = PomoExitRequest(
        supabaseUrl: input.supabaseUrl,
        supabaseAnonKey: input.supabaseAnonKey,
        accessToken: input.accessToken,
        refreshToken: input.refreshToken,
        sessionId: input.sessionId,
        userId: input.userId,
        ownerInstanceId: input.ownerInstanceId
      )
      if let data = try? JSONEncoder().encode(request) {
        UserDefaults.standard.set(data, forKey: exitRequestDefaultsKey)
      }
    }

    AsyncFunction("disarmExitRequestAsync") {
      UserDefaults.standard.removeObject(forKey: exitRequestDefaultsKey)
    }
  }
}
