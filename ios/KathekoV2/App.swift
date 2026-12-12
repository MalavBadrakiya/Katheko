import SwiftUI
import JavaScriptCore
import Security
import UniformTypeIdentifiers

// V2 deliberately preserves the entire JSON document, including legacy fields.
typealias JSON = [String: Any]
extension Dictionary where Key == String, Value == Any {
    func text(_ key: String) -> String { self[key] as? String ?? "" }
    func number(_ key: String) -> Int { (self[key] as? NSNumber)?.intValue ?? 0 }
    func flag(_ key: String) -> Bool { self[key] as? Bool ?? false }
    func object(_ key: String) -> JSON { self[key] as? JSON ?? [:] }
    func rows(_ key: String) -> [JSON] { self[key] as? [JSON] ?? [] }
}
struct AppFailure: LocalizedError { let message: String; var errorDescription: String? { message } }

enum SecureSession {
    static let query: [String: Any] = [kSecClass as String:kSecClassGenericPassword,
        kSecAttrService as String:"KathekoV2", kSecAttrAccount as String:"supabase-session"]
    static func load() -> Data? {
        var q=query; q[kSecReturnData as String]=true; q[kSecMatchLimit as String]=kSecMatchLimitOne
        var result: CFTypeRef?; guard SecItemCopyMatching(q as CFDictionary,&result)==errSecSuccess else { return nil }
        return result as? Data
    }
    static func save(_ data: Data) throws {
        let status=SecItemUpdate(query as CFDictionary,[kSecValueData as String:data] as CFDictionary)
        if status==errSecItemNotFound {
            var q=query; q[kSecValueData as String]=data
            q[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(q as CFDictionary,nil)==errSecSuccess else { throw AppFailure(message:"Could not securely save your session.") }
        } else if status != errSecSuccess { throw AppFailure(message:"Could not update your secure session.") }
    }
    static func clear() { SecItemDelete(query as CFDictionary) }
}

@MainActor final class Store: ObservableObject {
    @Published var state: JSON?; @Published var social: JSON=[:]
    @Published var busy=false; @Published var message: String?; @Published var ready=false
    @Published var user: JSON=[:]
#if targetEnvironment(simulator)
    @Published private(set) var debugPreview=false
#endif
    private var session: JSON=[:]; private var revision: String?
    private var refreshTask: Task<Void, Error>?
    let core: JSContext
    let config: JSON
    var uid: String { user.text("id") }
    var isPreview: Bool {
#if targetEnvironment(simulator)
        debugPreview
#else
        false
#endif
    }
    var habits: [JSON] { state?.rows("habits") ?? [] }
    var today: String { call("today",[state?.text("timezone").isEmpty == false ? state!.text("timezone") : "Europe/London"])?.toString() ?? "" }
    var points: Int { habits.reduce(0) { $0 + Int(call("points",[$1,today])?.toInt32() ?? 0) } }
    init() {
        guard let ctx=JSContext(), let coreURL=Bundle.main.url(forResource:"v2-core",withExtension:"js"),
              let source=try? String(contentsOf:coreURL,encoding:.utf8),
              let configURL=Bundle.main.url(forResource:"Backend",withExtension:"json"),
              let data=try? Data(contentsOf:configURL), let conf=(try? JSONSerialization.jsonObject(with:data)) as? JSON else {
            fatalError("Missing bundled Katheko resources. Run prepare-ios.cjs before building.")
        }
        core=ctx; config=conf; ctx.evaluateScript(source)
    }
    func call(_ function: String,_ args: [Any]) -> JSValue? {
        core.objectForKeyedSubscript("KathekoCore")?.objectForKeyedSubscript(function)?.call(withArguments:args)
    }
    func metric(_ h: JSON,_ date: String,_ mode: String) -> JSON { call(mode == "month" ? "month" : "week",[h,date.isEmpty ? today : date,today])?.toDictionary() as? JSON ?? [:] }
    func add(_ date: String,_ days: Int) -> String { call("add",[date,days])!.toString() }
    func monday(_ date: String) -> String { call("monday",[date])!.toString() }
    func days(_ start: String,_ end: String) -> [String] { call("dates",[start,end])?.toArray() as? [String] ?? [] }
    func range(_ date: String,_ mode: String) -> (String,String) {
        let date=date.isEmpty ? today : date
        if mode == "day" { return (date,date) }
        if mode == "week" { let a=monday(date); return (a,add(a,6)) }
        let m=metric(["startDate":"2000-01-01","weeklyTarget":1,"logs":[:]],date,"month")
        return (m.text("start"),m.text("end"))
    }
    func shift(_ date: String,_ mode: String,_ direction: Int) -> String {
        let anchor=date.isEmpty ? today : date
        if mode != "month" { return min(today,add(anchor,direction*(mode == "week" ? 7 : 1))) }
        let r=range(anchor,"month"); return min(today,direction < 0 ? add(r.0,-1) : add(r.1,1))
    }
    func request(_ path: String, method: String="POST", body: JSON?=nil, authenticated: Bool=true) async throws -> Any {
        if authenticated { try await refreshSession() }
        guard let url=URL(string:config.text("url")+path) else { throw AppFailure(message:"Invalid backend configuration.") }
        var req=URLRequest(url:url); req.httpMethod=method; req.timeoutInterval=30
        req.setValue(config.text("key"),forHTTPHeaderField:"apikey")
        req.setValue("application/json",forHTTPHeaderField:"Content-Type")
        if authenticated { req.setValue("Bearer "+session.text("access_token"),forHTTPHeaderField:"Authorization") }
        if let body { req.httpBody=try JSONSerialization.data(withJSONObject:body) }
        let (data,response)=try await URLSession.shared.data(for:req)
        let value=(try? JSONSerialization.jsonObject(with:data,options:.fragmentsAllowed)) ?? NSNull()
        guard let http=response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let error=value as? JSON ?? [:]
            throw AppFailure(message:error.text("msg").isEmpty ? (error.text("message").isEmpty ? error.text("error_description") : error.text("message")) : error.text("msg"))
        }
        return value
    }
    private func setSession(_ value: JSON) throws {
        var updated=value
        if updated["expires_at"] == nil { updated["expires_at"]=Date().timeIntervalSince1970+Double(value.number("expires_in")) }
        try SecureSession.save(JSONSerialization.data(withJSONObject:updated)); session=updated; user=value.object("user")
    }
    private func refreshSession() async throws {
        if let refreshTask { return try await refreshTask.value }
        guard !session.text("refresh_token").isEmpty else { throw AppFailure(message:"Please sign in again.") }
        if Double(session.number("expires_at")) > Date().timeIntervalSince1970+60 { return }
        let task=Task { @MainActor in
            let result=try await self.request("/auth/v1/token?grant_type=refresh_token",body:["refresh_token":self.session.text("refresh_token")],authenticated:false)
            guard let s=result as? JSON else { throw AppFailure(message:"Please sign in again.") }; try self.setSession(s)
        }
        refreshTask=task; defer { refreshTask=nil }; try await task.value
    }
    func boot() async {
        defer { ready=true }
#if targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-ui-preview") { openDebugPreview();return }
#endif
        guard let data=SecureSession.load(),let saved=(try? JSONSerialization.jsonObject(with:data)) as? JSON else { return }
        session=saved; user=saved.object("user")
        await perform { try await self.load() }
    }
    func authenticate(email:String,password:String,name:String,signup:Bool) async -> Bool {
        var needsVerification = false
        await perform {
            let endpoint = signup
                ? "/auth/v1/signup?redirect_to=https%3A%2F%2Fkatheko.vercel.app%2F%3Fverify%3Dsignup"
                : "/auth/v1/token?grant_type=password"
            let result=try await self.request(endpoint,body:["email":email,"password":password,"data":["display_name":name]],authenticated:false)
            guard let s=result as? JSON else { throw AppFailure(message:"Unexpected sign-in response.") }
            if signup && s.text("access_token").isEmpty {
                needsVerification = true
                return
            }
            guard !s.text("access_token").isEmpty else { throw AppFailure(message:"Unexpected sign-in response.") }
            try self.setSession(s); try await self.load()
        }
        return needsVerification
    }
    func recover(_ email:String) async {
        await perform { _ = try await self.request("/auth/v1/recover?redirect_to=https%3A%2F%2Fkatheko.vercel.app",body:["email":email],authenticated:false); self.message="Check your email. Reset your password on the web, then sign in here." }
    }
    func load() async throws {
        let result=try await request("/rest/v1/user_state?select=data,updated_at&user_id=eq.\(uid)",method:"GET")
        guard let rows=result as? [JSON] else { throw AppFailure(message:"Unable to load your account. No data was changed.") }
        let row=rows.first ?? [:]
        guard let normalised=call("normalise",[row.object("data"),user,today])?.toDictionary() as? JSON else { throw AppFailure(message:"Unable to read your saved account.") }
        state=normalised; revision=row["updated_at"] as? String
    }
    @discardableResult func rpc(_ name:String,_ body:JSON=[:]) async throws -> Any {
#if targetEnvironment(simulator)
        if debugPreview {
            if name == "share", body.flag("enabled"), let habit = habits.first(where: { $0.text("id") == body.text("habit") }) {
                let friend = body.text("friend")
                let share: JSON = ["owner_id":uid,"friend_id":friend,"habit_id":habit.text("id"),"habit":habit]
                social["shares"] = social.rows("shares").filter { $0.shareID != share.shareID } + [share]
            }
            if name == "suggest" {
                let edit: JSON = ["id":UUID().uuidString,"owner_id":body.text("owner"),"habit_id":body.text("habit"),"actor_name":"You","status":"pending","log_date":body.text("log_day"),"completed":body.flag("done"),"reason":body.text("note")]
                social["edits"] = [edit] + social.rows("edits")
            }
            if name == "search" { return [JSON]() }
            return NSNull()
        }
#endif
        return try await request("/rest/v1/rpc/katheko_v2_"+name,body:body)
    }
    func perform(_ action:() async throws -> Void) async {
        guard !busy else { return }; busy=true; defer { busy=false }
        do { try await action() } catch { message=error.localizedDescription.isEmpty ? "Connection failed. Please retry." : error.localizedDescription }
    }
    func save(_ transform:(inout JSON)->Void) async throws {
        guard var next=state else { throw AppFailure(message:"Load your account before editing.") }
        transform(&next)
#if targetEnvironment(simulator)
        if debugPreview { state=next;return }
#endif
        let result=try await rpc("save",["payload":next,"expected_revision":revision as Any? ?? NSNull()])
        guard let stamp=result as? String else { throw AppFailure(message:"Unexpected save response. Reload to check your data.") }
        state=next; revision=stamp
    }
    func toggle(_ h:JSON,_ day:String) async {
        guard day<=today,day>=h.text("startDate"),!h.flag("archived") else { return }
        await perform { try await self.save { s in
            var hs=s.rows("habits"); guard let i=hs.firstIndex(where:{$0.text("id")==h.text("id")}) else { return }
            var logs=hs[i].object("logs"); if logs.flag(day) { logs.removeValue(forKey:day) } else { logs[day]=true }
            hs[i]["logs"]=logs;s["habits"]=hs
        } }
    }
    func editHabit(_ original:JSON?,title:String,type:String,target:Int) async -> Bool {
        var success=false
        await perform { try await self.save { s in
            var hs=s.rows("habits")
            if let original,let i=hs.firstIndex(where:{$0.text("id")==original.text("id")}) {
                hs[i]["title"]=title;hs[i]["type"]=type
                if target != hs[i].number("weeklyTarget") {
                    var history=hs[i].rows("targetHistory")
                    if history.isEmpty { history=[["from":hs[i].text("startDate"),"target":hs[i].number("weeklyTarget")]] }
                    let from=self.add(self.monday(self.today),7);history.removeAll{$0.text("from")==from}
                    history.append(["from":from,"target":target]);hs[i]["targetHistory"]=history;hs[i]["weeklyTarget"]=target
                }
            } else { hs.append(["id":UUID().uuidString.lowercased(),"userId":self.uid,"title":title,"type":type,"weeklyTarget":target,"startDate":self.today,"createdAt":ISO8601DateFormatter().string(from:Date()),"logs":JSON()]) }
            s["habits"]=hs
        };success=true };return success
    }
    func archive(_ habit:JSON) async {
        await perform { try await self.save { s in var hs=s.rows("habits");guard let i=hs.firstIndex(where:{$0.text("id")==habit.text("id")}) else{return};hs[i]["archived"] = !habit.flag("archived");if habit.flag("archived"){hs[i].removeValue(forKey:"archivedAt")}else{hs[i]["archivedAt"]=self.today};s["habits"]=hs } }
    }
    func deleteHabit(_ habit:JSON) async {
        guard habit.flag("archived") else { message="Archive this habit before deleting it.";return }
        await perform {
            if !self.isPreview {
                for share in self.social.rows("shares").filter({$0.text("owner_id")==self.uid && $0.text("habit_id")==habit.text("id")}) {
                    _ = try await self.rpc("share",["habit":habit.text("id"),"friend":share.text("friend_id"),"enabled":false])
                }
            }
            try await self.save { state in state["habits"]=state.rows("habits").filter{$0.text("id") != habit.text("id")} }
            self.social["shares"]=self.social.rows("shares").filter{$0.text("habit_id") != habit.text("id") || $0.text("owner_id") != self.uid}
        }
    }
    func refreshSocial() async throws {
#if targetEnvironment(simulator)
        if debugPreview { return }
#endif
        social=try await rpc("social") as? JSON ?? [:]
    }
    func socialAction(_ name:String,_ args:JSON) async {
#if targetEnvironment(simulator)
        if debugPreview {
            if name == "share",!args.flag("enabled") {
                social["shares"]=social.rows("shares").filter{!($0.text("owner_id")==uid && $0.text("friend_id")==args.text("friend") && $0.text("habit_id")==args.text("habit"))}
            }
            return
        }
#endif
        await perform { try await self.rpc(name,args); if name == "resolve" { try await self.load() };try await self.refreshSocial() }
    }
    func track(_ share:JSON) async {
        let origin=share.text("owner_id")+":"+share.text("habit_id")
        guard !habits.contains(where:{$0.text("sharedOrigin")==origin}) else {message="Already in your habits.";return}
        await perform {
            let id=UUID().uuidString.lowercased(),h=share.object("habit")
            try await self.save { s in var hs=s.rows("habits");hs.append(["id":id,"userId":self.uid,"title":h.text("title"),"type":h.text("type"),"weeklyTarget":Int(self.call("target",[h,self.today])?.toInt32() ?? 1),"startDate":self.today,"createdAt":ISO8601DateFormatter().string(from:Date()),"logs":JSON(),"sharedOrigin":origin]);s["habits"]=hs }
            do { try await self.rpc("share",["habit":id,"friend":share.text("owner_id"),"enabled":true]) } catch { throw AppFailure(message:"Habit added. Sharing failed; use Share to try again.") }
            try await self.refreshSocial()
        }
    }
    func signOut() async { await perform { _ = try? await self.request("/auth/v1/logout");SecureSession.clear();self.session=[:];self.user=[:];self.state=nil;self.social=[:];self.revision=nil } }
    func deleteAccount() async { await perform {
        _ = try await self.request("/functions/v1/katheko-delete-account",body:["confirmation":"DELETE"])
        SecureSession.clear();self.session=[:];self.user=[:];self.state=nil;self.social=[:];self.revision=nil
    } }
#if targetEnvironment(simulator)
    func openDebugPreview() {
        debugPreview=true
        let current=today,start=add(current,-40),friend="preview-friend"
        user=["id":"preview-user","email":"preview@katheko.local","user_metadata":["display_name":"Preview"]]
        let sample:[(String,String,Int,Int)]=[("Read for 20 minutes","build",5,0),("Move your body","build",4,1),("No late-night scrolling","break",6,2),("Write a little","build",3,3)]
        let hs:[JSON]=sample.enumerated().map{index,item in
            let logs=Dictionary(uniqueKeysWithValues:days(start,current).enumerated().compactMap{offset,day in (offset+item.3)%7<item.2 && day != current ? (day,true) : nil})
            return ["id":"preview-habit-\(index)","userId":"preview-user","title":item.0,"type":item.1,"weeklyTarget":item.2,"startDate":start,"createdAt":"\(start)T09:00:00Z","logs":logs]
        }
        state=["version":2,"timezone":"Europe/London","users":[["id":"preview-user","name":"Preview","email":"preview@katheko.local"]],"activeUserId":"preview-user","habits":hs]
        let shared:JSON=["owner_id":friend,"friend_id":"preview-user","habit_id":"shared-reading","owner_name":"Alex Morgan","habit":["id":"shared-reading","title":"Morning walk","type":"build","weeklyTarget":5,"startDate":start,"logs":[add(current,-1):true]]]
        let own:JSON=["owner_id":"preview-user","friend_id":friend,"habit_id":"preview-habit-0","friend_name":"Alex Morgan","habit":hs[0]]
        let second:JSON=["owner_id":"preview-priya","friend_id":"preview-user","habit_id":"shared-writing","owner_name":"Priya Shah","habit":["id":"shared-writing","title":"Morning pages","type":"build","weeklyTarget":3,"startDate":start,"logs":JSON()]]
        social=["friends":[["id":friend,"name":"Alex Morgan","xp":460,"gain":100,"myGain":160],["id":"preview-priya","name":"Priya Shah","xp":590,"gain":230,"myGain":160]],"incoming":[],"outgoing":[],"shares":[shared,own,second],"edits":[]]
        ready=true
    }
#endif
}

private let lime=Color(red:0.73,green:0.96,blue:0.47)
@main struct KathekoV2App: App {
    @StateObject private var store=Store()
    var body: some Scene { WindowGroup { RootView().environmentObject(store).tint(lime).preferredColorScheme(.dark).task { await store.boot() } } }
}
struct RootView: View {
    @EnvironmentObject var store:Store
    @Environment(\.scenePhase) private var phase
    var body: some View {
        Group {
            if !store.ready { ProgressView("Opening Katheko…") }
            else if store.state != nil { MainTabs() }
            else if !store.uid.isEmpty { VStack(spacing:20){Text("Your data is safe.").font(.title);Text("We could not load your account. Nothing has been saved.");Button("Retry"){Task{await store.perform{try await store.load()}}};Button("Sign out"){Task{await store.signOut()}}}.padding() }
            else { AuthView() }
        }
        .disabled(store.busy)
        .overlay(alignment:.top){if store.busy{ProgressView().padding().background(.ultraThinMaterial,in:Capsule())}}
        .alert("Katheko",isPresented:Binding(get:{store.message != nil},set:{if !$0{store.message=nil}})){Button("OK"){store.message=nil}}message:{Text(store.message ?? "")}
        .onChange(of:phase){_,new in if new == .active,store.ready,store.state != nil,!store.isPreview {Task{await store.perform{try await store.load();try await store.refreshSocial()}}}}
    }
}
struct AuthView: View {
    @EnvironmentObject var store:Store
    @State private var email=""
    @State private var password=""
    @State private var name=""
    @State private var signup=false
    @State private var verificationEmail = ""
    @State private var showVerification = false
    var body:some View {
        ScrollView { VStack(alignment:.leading,spacing:24){
            Image("KathekoWordmark").resizable().scaledToFit().frame(width: 190).accessibilityLabel("Kathēkō")
            Text(signup ? "Start with one habit." : "Welcome back.").font(.title)
            if !signup && !verificationEmail.isEmpty {
                Text("Verify your email before signing in.").font(.subheadline).foregroundStyle(lime)
            }
            if signup {TextField("Name",text:$name).textContentType(.name)}
            TextField("Email",text:$email).textContentType(.emailAddress).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
            SecureField("Password",text:$password).textContentType(signup ? .newPassword : .password)
            Button(signup ? "Create account" : "Sign in") {
                Task {
                    let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
                    if await store.authenticate(email: address, password: password, name: name, signup: signup) {
                        verificationEmail = address
                        password = ""
                        signup = false
                        showVerification = true
                    }
                }
            }.buttonStyle(.borderedProminent).disabled(email.isEmpty || password.isEmpty || (signup && (password.count<8 || name.isEmpty)))
            Button(signup ? "Already have an account?" : "Create an account"){signup.toggle(); verificationEmail = ""}
            Button("Forgot password?"){Task{await store.recover(email)}}.disabled(email.isEmpty)
#if targetEnvironment(simulator)
            Divider();Button("Open demo workspace"){store.openDebugPreview()}.buttonStyle(.bordered)
#endif
        }.textFieldStyle(.roundedBorder).padding(28).frame(maxWidth:500)}
        .alert("Check your email", isPresented: $showVerification) {
            Button("Back to sign in", role: .cancel) {}
        } message: {
            Text("Look for a verification email at \(verificationEmail). Open it and choose Verify email before signing in. Check your spam or junk folder if the email hasn’t arrived.")
        }
    }
}
struct MainTabs: View {
    @EnvironmentObject var store:Store
    @Environment(\.scenePhase) private var phase
    @State private var selected=0
    @AppStorage("katheko-v2-tutorial-complete") private var tutorialComplete=false
    @State private var tutorialPresented=false
    var body:some View { TabView(selection:$selected){
        NavigationStack{HabitsView()}.tabItem{Label("Habits",systemImage:"checkmark.circle")}.tag(0)
        NavigationStack{SocialView()}.tabItem{Label("Social",systemImage:"person.2")}.tag(1)
        NavigationStack{AnalyticsView()}.tabItem{Label("Analytics",systemImage:"chart.bar")}.tag(2)
        NavigationStack{ProfileView(replayTutorial:{tutorialPresented=true})}.tabItem{Label("Profile",systemImage:"triangle")}.tag(3)
    }.fullScreenCover(isPresented:$tutorialPresented){TutorialView{tutorialComplete=true;tutorialPresented=false}}
    .onAppear{if !tutorialComplete{tutorialPresented=true}}
    .task {
        while !Task.isCancelled {
            do { try await Task.sleep(for:.seconds(30)) } catch { return }
            if phase == .active,store.state != nil,!store.busy,!store.isPreview {
                await store.perform { try await store.load();if selected == 1 || selected == 3 {try await store.refreshSocial()} }
            }
        }
    } }
}
struct PeriodPicker:View {
    @EnvironmentObject var store:Store
    @Binding var mode:String;@Binding var date:String;var analytics=false
    var body:some View{VStack(spacing:12){Picker("Period",selection:$mode){if !analytics{Text("Day").tag("day")};Text("Week").tag("week");Text("Month").tag("month")}.pickerStyle(.segmented)
        let anchor=date.isEmpty ? store.today : date,r=store.range(anchor,mode)
        HStack(spacing:14){Button{date=store.shift(anchor,mode,-1)}label:{Image(systemName:"chevron.left").frame(width:32,height:32)}.accessibilityLabel("Previous \(mode)");Spacer();VStack(spacing:2){Text(mode == "month" ? String(anchor.prefix(7)) : mode == "week" ? "\(r.0) – \(r.1)" : r.0).font(.subheadline.weight(.semibold)).monospacedDigit();if anchor != store.today{Button("Back to today"){date=store.today}.font(.caption)}};Spacer();Button{date=store.shift(anchor,mode,1)}label:{Image(systemName:"chevron.right").frame(width:32,height:32)}.accessibilityLabel("Next \(mode)").disabled(r.1>=store.today)}.buttonStyle(.borderless)
    }.padding(.vertical,4)}
}
struct SharedWeekPicker:View {
    @EnvironmentObject var store:Store
    @Binding var date:String
    var body:some View{let anchor=date.isEmpty ? store.today : date,a=store.monday(anchor),b=store.add(a,6)
        HStack(spacing:14){Button{date=store.shift(anchor,"week",-1)}label:{Image(systemName:"chevron.left").frame(width:32,height:32)}.accessibilityLabel("Previous shared week");Spacer();VStack(spacing:2){Text("\(a) – \(b)").font(.caption.weight(.semibold)).monospacedDigit();if a != store.monday(store.today){Button("This week"){date=store.today}.font(.caption)}};Spacer();Button{date=store.shift(anchor,"week",1)}label:{Image(systemName:"chevron.right").frame(width:32,height:32)}.accessibilityLabel("Next shared week").disabled(b>=store.today)}.buttonStyle(.borderless)
    }
}
struct HabitDays:View {
    @EnvironmentObject var store:Store
    let habit:JSON;let dates:[String];var action:((String)->Void)?=nil
    var body:some View { LazyVGrid(columns:Array(repeating:GridItem(.flexible(),spacing:4),count:7),spacing:8){ForEach(dates,id:\.self){day in
        Button{if let action{action(day)}else{Task{await store.toggle(habit,day)}}}label:{VStack(spacing:5){Text(String(day.suffix(2))).font(.caption);Image(systemName:habit.object("logs").flag(day) ? "checkmark.circle.fill" : "circle").font(.title3)}.frame(maxWidth:.infinity,minHeight:44)}
        .disabled(day>store.today || day<habit.text("startDate") || habit.flag("archived"))
        .accessibilityLabel("\(habit.text("title")), \(day), \(habit.object("logs").flag(day) ? "completed" : "not logged")")
    }} }
}
struct HabitSelection:Identifiable{let id=UUID();var habit:JSON?}
struct TutorialView: View {
    let complete: () -> Void
    @State private var page = 0
    @State private var sampleLogged = false
    @AccessibilityFocusState private var headingFocused: Bool

    private let steps = [
        ("Habits", "Choose a habit", "Open Habits. Tap the plus button at the top."),
        ("Habits", "Set it up", "Choose a name and set a weekly goal."),
        ("Habits", "Try logging a day", "Tap the sample habit to mark today. Tap it again to undo."),
        ("Social", "Share with a friend", "Open Social. Search for a friend using Find."),
        ("Analytics", "See your progress", "Open Analytics to see how close you are to your goal."),
        ("Profile", "Find help again", "Open Profile and look for Help.")
    ]

    var body: some View {
        let (section, title, instruction) = steps[page]
        let last = page == steps.count - 1
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("\(section) · \(page + 1) of \(steps.count)").foregroundStyle(lime)
                Text(title).font(.largeTitle.bold())
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($headingFocused)
                Text(instruction)
                VStack(alignment: .leading, spacing: 12) {
                    Text(page == 2 ? "Practice only" : "Example screen")
                        .font(.caption).foregroundStyle(.secondary)
                    example
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(white: 0.1), in: RoundedRectangle(cornerRadius: 16))
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 16) { controls(last: last) }
                    VStack(alignment: .leading, spacing: 8) { controls(last: last) }
                }
            }
            .frame(maxWidth: 480, alignment: .leading)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .background(Color.black.ignoresSafeArea())
        .preferredColorScheme(.dark)
        .onChange(of: page) { _, _ in headingFocused = true }
    }

    @ViewBuilder
    private func controls(last: Bool) -> some View {
        if page > 0 {
            Button("Back") { page -= 1 }.buttonStyle(.bordered)
        }
        Button(last ? "Done" : "Next") {
            if last { complete() } else { page += 1 }
        }
        .buttonStyle(.borderedProminent)
        .tint(lime)
        .foregroundStyle(.black)
        if !last { Button("Close tutorial", action: complete) }
    }

    @ViewBuilder
    private var example: some View {
        switch page {
        case 0:
            HStack {
                Text("Make today count.").font(.headline)
                Spacer()
                Label("Habit", systemImage: "plus")
                    .foregroundStyle(lime)
                    .accessibilityLabel("Add habit")
            }
        case 1:
            cue("Habit name", "Read 20 minutes")
            cue("Build", "Do something more often.")
            cue("Break", "Go without something.")
            cue("Days per week", "Try 3 days. Then tap Save.")
        case 2:
            Button { sampleLogged.toggle() } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Read 20 minutes").font(.headline)
                        Text(sampleLogged ? "Marked for today" : "Today").foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: sampleLogged ? "checkmark.circle.fill" : "circle")
                        .font(.title).foregroundStyle(lime)
                }
                .padding(12)
                .frame(minHeight: 52)
                .background(Color.black, in: RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Read 20 minutes, sample habit")
            .accessibilityValue(sampleLogged ? "Marked for today" : "Not marked")
        case 3:
            cue("Connect", "Send them a request.")
            cue("Share", "Once they accept, choose which habit they can see.")
        case 4:
            Text("Week  ·  Month").font(.headline).foregroundStyle(lime)
            cue("Read 20 minutes", "2 of 3 days logged")
            ProgressView(value: 2, total: 3).tint(lime).accessibilityHidden(true)
        default:
            cue("Help", "How Katheko works")
            Text("Replay tutorial").font(.headline).foregroundStyle(lime)
        }
    }

    private func cue(_ label: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.headline).foregroundStyle(lime)
            Text(detail).foregroundStyle(.secondary)
        }
    }
}
struct DayHabitButton:View {
    @EnvironmentObject var store:Store
    let habit:JSON;let day:String
    var completed:Bool{habit.object("logs").flag(day)}
    var body:some View{Button{Task{await store.toggle(habit,day)}}label:{HStack(spacing:16){VStack(alignment:.leading,spacing:6){Text(habit.text("title")).font(.title3.bold()).multilineTextAlignment(.leading);Text(habit.text("type")=="break" ? "Avoid today" : "Complete today").font(.caption).foregroundStyle(.secondary)};Spacer();Image(systemName:completed ? "checkmark.circle.fill" : "circle").font(.system(size:38)).foregroundStyle(completed ? lime : .secondary)}.padding(18).frame(maxWidth:.infinity,minHeight:96).background(completed ? lime.opacity(0.16) : Color(white:0.10),in:RoundedRectangle(cornerRadius:18)).overlay(RoundedRectangle(cornerRadius:18).stroke(completed ? lime : Color.white.opacity(0.12),lineWidth:1))}.buttonStyle(.plain).disabled(day>store.today || day<habit.text("startDate") || habit.flag("archived")).accessibilityLabel("\(habit.text("title")), \(day), \(completed ? "completed" : "not logged")")
    }
}
struct HabitsView:View {
    @EnvironmentObject var store:Store
    @State private var mode="day"
    @State private var date=""
    @State private var archived=false
    @State private var editor:HabitSelection?
    @State private var deleteCandidate:JSON?
    var body:some View {List{
        Section{PeriodPicker(mode:$mode,date:$date)}
        ForEach(store.habits.filter{$0.flag("archived")==archived},id:\.selfID){h in
            if archived {HStack{VStack(alignment:.leading,spacing:4){Text(h.text("title")).font(.headline);Text("History kept through \(h.text("archivedAt"))").font(.caption).foregroundStyle(.secondary)};Spacer();Button("Restore"){Task{await store.archive(h)}};Button(role:.destructive){deleteCandidate=h}label:{Image(systemName:"trash")}.accessibilityLabel("Delete \(h.text("title")) forever")}.buttonStyle(.borderless)}
            else if mode == "day" {let r=store.range(date,mode);DayHabitButton(habit:h,day:r.0).listRowInsets(EdgeInsets(top:6,leading:16,bottom:6,trailing:16)).listRowBackground(Color.clear).swipeActions{Button("Edit"){editor=HabitSelection(habit:h)}.tint(.gray)}}
            else {Section{HStack{VStack(alignment:.leading){Text(h.text("title")).font(.headline);let m=store.metric(h,date,mode);Text("\(m.number("done"))/\(m.number("goal")) this \(mode == "month" ? "month" : "week")").font(.caption).foregroundStyle(.secondary)};Spacer();Button{editor=HabitSelection(habit:h)}label:{Image(systemName:"ellipsis")}.accessibilityLabel("Edit \(h.text("title"))")}
                    let r=store.range(date,mode);HabitDays(habit:h,dates:store.days(r.0,r.1))
                }.listRowBackground(Color(white:0.08))}
        }
        if store.habits.filter({$0.flag("archived")==archived}).isEmpty{Text(archived ? "No archived habits." : "Start small. Add your first habit.").foregroundStyle(.secondary)}
        Section{Button(archived ? "Active habits" : "Archived habits"){archived.toggle()}}
            .listSectionSpacing(.custom(24))
    }.navigationTitle("Make today count.").toolbar{Button{editor=HabitSelection()}label:{Label("Habit",systemImage:"plus")}}
    .sheet(item:$editor){item in HabitEditor(habit:item.habit)}
    .confirmationDialog("Delete this habit forever?",isPresented:Binding(get:{deleteCandidate != nil},set:{if !$0{deleteCandidate=nil}}),presenting:deleteCandidate){habit in
        Button("Delete habit",role:.destructive){Task{await store.deleteHabit(habit)}}
    }message:{habit in Text("\(habit.text("title")) and its complete history will be permanently removed.\n\nKeeping it archived preserves the points you earned and your progress over time. Delete only if it was created by mistake or you want its record removed. This cannot be undone.")}
    .onAppear{if date.isEmpty{date=store.today}}
    .refreshable{await store.perform{try await store.load()}}
    }
}
extension Dictionary where Key==String,Value==Any {var selfID:String{text("id")}}
struct HabitEditor:View {
    @EnvironmentObject var store:Store;@Environment(\.dismiss) var dismiss
    var habit:JSON?
    @State private var title=""
    @State private var type="build"
    @State private var target=4
    @State private var confirmArchive=false
    var body:some View{NavigationStack{Form{TextField("Habit name",text:$title);Picker("Direction",selection:$type){Text("Build").tag("build");Text("Break").tag("break")};Stepper("\(target) days per week",value:$target,in:1...7)
        if habit != nil{Text("Target changes begin next Monday. Earlier weeks keep their targets.").font(.caption);Button(habit!.flag("archived") ? "Restore habit" : "Archive habit"){confirmArchive=true}}
    }.navigationTitle(habit == nil ? "New habit" : "Edit habit").toolbar{ToolbarItem(placement:.cancellationAction){Button("Cancel"){dismiss()}};ToolbarItem(placement:.confirmationAction){Button("Save"){Task{if await store.editHabit(habit,title:title.trimmingCharacters(in:.whitespacesAndNewlines),type:type,target:target){dismiss()}}}.disabled(title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || title.count>80)}}
    .confirmationDialog("Keep this habit's history and change its archive status?",isPresented:$confirmArchive){Button("Confirm"){if let habit{Task{await store.archive(habit);dismiss()}}}}
    .onAppear{if let habit{title=habit.text("title");type=habit.text("type");target=habit.number("weeklyTarget")}}
    }}
}
private struct CollapsibleSection<Content: View>: View {
    let title: String
    let content: Content

    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        Section {
            DisclosureGroup(title) { content }
        }
    }
}

struct AnalyticsView:View {
    @EnvironmentObject var store:Store
    @State private var mode="week"
    @State private var date=""
    var rows:[JSON]{store.habits.filter{!$0.flag("archived")}}
    var body:some View{List{Section{PeriodPicker(mode:$mode,date:$date,analytics:true)}
        let metrics=rows.map{store.metric($0,date,mode)},eligible=metrics.filter{$0.number("goal")>0}
        let goal=eligible.reduce(0){$0+$1.number("goal")},done=eligible.reduce(0){$0+min($1.number("done"),$1.number("goal"))}
        Section(mode == "month" ? "Monthly progress" : "Weekly progress"){
            LabeledContent("Target progress",value:"\(goal>0 ? Int((Double(done)/Double(goal)*100).rounded()) : 0)%")
            LabeledContent("Logs",value:"\(metrics.reduce(0){$0+$1.number("done")})")
            LabeledContent("Targets met",value:"\(eligible.filter{$0.flag("met")}.count) / \(eligible.count)")
        }
        CollapsibleSection(mode == "month" ? "Monthly targets" : "Weekly targets"){ForEach(rows,id:\.selfID){h in let m=store.metric(h,date,mode);VStack(alignment:.leading){LabeledContent(h.text("title"),value:"\(m.number("done")) / \(m.number("goal"))");ProgressView(value:Double(m.number("percent")),total:100)}}}
        CollapsibleSection("Daily activity"){let r=store.range(date,mode);ForEach(store.days(r.0,min(r.1,store.today)),id:\.self){d in LabeledContent(d,value:"\(rows.reduce(0){$0+Int(store.call("count",[$1,d,d])?.toInt32() ?? 0)}) logs")}}
    }.navigationTitle("See your rhythm.").onAppear{if date.isEmpty{date=store.today}}.refreshable{await store.perform{try await store.load()}}}
}

struct SocialSheet: Identifiable { let id=UUID();let kind:String;let data:JSON }
private struct CircleNotification: Identifiable {
    let id: String
    let signature: String
    let label: String
    let isNew: Bool
}

struct SocialView:View {
    @EnvironmentObject var store:Store
    @State private var query=""
    @State private var results:[JSON]=[]
    @State private var sheet:SocialSheet?
    @State private var revoke:JSON?
    @State private var sharedDates: [String: String] = [:]
    @State private var notificationsPresented = false
    @State private var presentedNotifications: [CircleNotification] = []
    @State private var seenNotifications: [String: String] = [:]

    private var seenKey: String { "katheko-v2-seen-\(store.uid)" }
    private var notifications: [CircleNotification] {
        let activity = store.call("socialActivity", [store.social, store.uid])?.toArray() as? [JSON] ?? []
        return activity.map { item in
            let id = item.text("key")
            let signature = item.text("signature")
            return CircleNotification(id: id, signature: signature, label: item.text("label"), isNew: seenNotifications[id] != signature)
        }
    }
    var body:some View{List{
        Section{HStack{TextField("Name or username",text:$query).autocorrectionDisabled();Button("Find"){Task{await store.perform{results=try await store.rpc("search",["query":query]) as? [JSON] ?? []}}}.disabled(query.trimmingCharacters(in:.whitespaces).count<2)}
            ForEach(results,id:\.selfID){p in HStack{Text(p.text("display_name").isEmpty ? p.text("username") : p.text("display_name"));Spacer();Button("Connect"){Task{await store.socialAction("friend",["other_id":p.text("id")]);results=[]}}}}
        }
        if !store.social.rows("incoming").isEmpty || !store.social.rows("outgoing").isEmpty {CollapsibleSection("Requests"){
            ForEach(store.social.rows("incoming"),id:\.selfID){p in VStack(alignment:.leading){Text(p.text("name"));HStack{Button("Accept"){respond(p,"accept")};Button("Decline"){respond(p,"decline")}}}}
            ForEach(store.social.rows("outgoing"),id:\.selfID){p in HStack{Text(p.text("name"));Spacer();Button("Cancel"){respond(p,"cancel")}}}
        }}
        Section("Friends") {
            ForEach(store.social.rows("friends"), id: \.selfID) { friend in
                friendCard(friend).listRowBackground(Color.clear)
            }
            if store.social.rows("friends").isEmpty {
                Text("Find your first accountability partner.").foregroundStyle(.secondary)
            }
        }
        Section {
            DisclosureGroup("Edit history") {
                let edits = store.social.rows("edits")
                ForEach(edits, id: \.selfID) { edit in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(editHabitTitle(edit)).font(.headline)
                        let actor = edit.text("actor_name").isEmpty ? "Friend" : edit.text("actor_name")
                        let suggestion = edit.flag("completed") ? "completed" : "not completed"
                        let date = edit.text("log_date")
                        (Text("\(actor) suggested ") + Text(suggestion).bold() + Text(" · \(date)"))
                            .font(.subheadline)
                        Text(edit.text("reason"))
                        Text(edit.text("status").capitalized).foregroundStyle(lime)
                        if edit.text("owner_id") == store.uid && edit.text("status") == "pending" {
                            HStack {
                                Button("Apply") { resolve(edit, true) }
                                Button("Decline") { resolve(edit, false) }
                            }
                        }
                    }
                    .padding(.vertical, 8)
                }
                if edits.isEmpty { Text("Suggestions and decisions appear here.").foregroundStyle(.secondary) }
            }
        }
    }.navigationTitle("Better together.").buttonStyle(.borderless)
    .toolbar {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button { Task { await store.perform { try await store.refreshSocial() } } } label: {
                Image(systemName: "arrow.clockwise")
            }.accessibilityLabel("Refresh friends")
            let unread = notifications.contains { $0.isNew }
            Button {
                presentedNotifications = notifications
                notificationsPresented = true
            } label: {
                Image(systemName: "bell")
                    .frame(width: 32, height: 32)
                    .background(.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                    .overlay(alignment: .topTrailing) {
                        if unread { Circle().fill(lime).frame(width: 7, height: 7) }
                    }
            }.accessibilityLabel(unread ? "Notifications, new activity" : "Notifications")
        }
    }
    .onChange(of: store.uid, initial: true) {
        sharedDates = [:]
        seenNotifications = UserDefaults.standard.dictionary(forKey: seenKey) as? [String: String] ?? [:]
    }
    .fullScreenCover(isPresented: $notificationsPresented) {
        NavigationStack {
            List {
                if presentedNotifications.isEmpty {
                    Text("No notifications yet.").foregroundStyle(.secondary)
                }
                ForEach(presentedNotifications) { item in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Circle().fill(item.isNew ? lime : .clear).frame(width: 8, height: 8)
                            .accessibilityHidden(true)
                        Text(item.label)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(item.isNew ? "New notification" : "")
                }
            }
            .navigationTitle("Notifications")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Close") { notificationsPresented = false } } }
        }
        .onAppear {
            seenNotifications = Dictionary(uniqueKeysWithValues: presentedNotifications.map { ($0.id, $0.signature) })
            UserDefaults.standard.set(seenNotifications, forKey: seenKey)
        }
    }
    .task{await store.perform{try await store.refreshSocial()}}
    .refreshable{await store.perform{try await store.refreshSocial()}}
    .sheet(item:$sheet){s in SocialEditor(sheet:s)}
    .confirmationDialog("Stop sharing this habit?",isPresented:Binding(get:{revoke != nil},set:{if !$0{revoke=nil}}),presenting:revoke){s in Button("Stop sharing",role:.destructive){Task{await store.socialAction("share",["habit":s.text("habit_id"),"friend":s.text("friend_id"),"enabled":false])}}}
    }
    private func editHabitTitle(_ edit: JSON) -> String {
        let habitID = edit.text("habit_id")
        let owner = edit.text("owner_id")
        let title: String?
        if owner == store.uid {
            title = store.habits.first { $0.text("id") == habitID }?.text("title")
        } else {
            title = store.social.rows("shares").first {
                $0.text("habit_id") == habitID && $0.text("owner_id") == owner
            }?.object("habit").text("title")
        }
        return title.flatMap { $0.isEmpty ? nil : $0 } ?? "Habit unavailable"
    }

    private func friendCard(_ friend: JSON) -> some View {
        let name = friend.text("name")
        let friendID = friend.text("id")
        let lead = friend.number("myGain") - friend.number("gain")
        let together = max(0, min(friend.number("myGain"), friend.number("gain")))
        let shares = store.social.rows("shares")
        let outgoing = shares.filter { $0.text("owner_id") == store.uid && $0.text("friend_id") == friendID }
        let incoming = shares.filter { $0.text("owner_id") == friendID && $0.text("friend_id") == store.uid }
        let date = Binding(get: { sharedDates[friendID] ?? store.today }, set: { sharedDates[friendID] = $0 })
        let monday = store.monday(date.wrappedValue)
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(name).font(.headline)
                    Text("\(friend.number("xp")) points").font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .trailing, spacing: 6) {
                    Grid(alignment: .trailing, horizontalSpacing: 8, verticalSpacing: 4) {
                        GridRow {
                            Text("Your lead").foregroundStyle(.secondary)
                            Text(lead >= 0 ? "+\(lead)" : "\(lead)").foregroundStyle(lead > 0 ? lime : Color.primary)
                        }
                        GridRow {
                            Text("Together").foregroundStyle(.secondary)
                            Text("\(together)")
                        }
                    }
                    .font(.subheadline)
                    .monospacedDigit()
                    Button("Share") { sheet = SocialSheet(kind: "share", data: friend) }
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Share a habit with \(name)")
                }
            }
            Divider()
            Text("You're sharing").font(.subheadline.weight(.semibold))
            if outgoing.isEmpty { Text("No habits shared yet.").font(.subheadline).foregroundStyle(.secondary) }
            ForEach(outgoing, id: \.shareID) { share in
                let title = share.object("habit").text("title")
                HStack {
                    Text(title).font(.subheadline)
                    Spacer()
                    Button("Stop sharing") { revoke = share }.buttonStyle(.bordered)
                        .accessibilityLabel("Stop sharing \(title) with \(name)")
                }
            }
            Divider()
            Text("Shared with you").font(.subheadline.weight(.semibold))
            if incoming.isEmpty {
                Text("No habits shared yet.").font(.subheadline).foregroundStyle(.secondary)
            } else {
                SharedWeekPicker(date: date)
                ForEach(incoming, id: \.shareID) { share in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(share.object("habit").text("title")).font(.headline)
                        HabitDays(habit: share.object("habit"), dates: store.days(monday, store.add(monday, 6))) { day in
                            var data = share
                            data["date"] = day
                            sheet = SocialSheet(kind: "suggest", data: data)
                        }
                        Button("Track this together") { Task { await store.track(share) } }
                    }
                }
                Text("Tap a day to suggest a correction.").font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(white: 0.10), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(.white.opacity(0.12)))
    }
    func respond(_ p:JSON,_ decision:String){Task{await store.socialAction("respond",["request_id":p.text("id"),"decision":decision])}}
    func resolve(_ e:JSON,_ accept:Bool){Task{await store.socialAction("resolve",["edit_id":e.text("id"),"accept_edit":accept])}}
}
extension Dictionary where Key==String,Value==Any{var shareID:String{text("owner_id")+":"+text("friend_id")+":"+text("habit_id")}}
struct SocialEditor:View {
    @EnvironmentObject var store:Store;@Environment(\.dismiss) var dismiss
    let sheet:SocialSheet
    @State private var habit=""
    @State private var reason=""
    var body:some View{NavigationStack{Form{
        if sheet.kind == "share"{Picker("Habit",selection:$habit){ForEach(store.habits.filter{!$0.flag("archived")},id:\.selfID){h in Text(h.text("title")).tag(h.text("id"))}};Text("Your friend sees this habit's history and can suggest corrections. You approve each change.").font(.caption)}
        else{Text(sheet.data.object("habit").text("title"));Text(sheet.data.text("date"));Text(sheet.data.object("habit").object("logs").flag(sheet.data.text("date")) ? "Suggest not completed" : "Suggest completed");TextField("Reason",text:$reason,axis:.vertical)}
    }.navigationTitle(sheet.kind == "share" ? "Share a habit" : "Suggest correction")
    .toolbar{ToolbarItem(placement:.cancellationAction){Button("Cancel"){dismiss()}};ToolbarItem(placement:.confirmationAction){Button("Send"){Task{var sent=false;await store.perform{
        if sheet.kind == "share"{try await store.rpc("share",["habit":habit,"friend":sheet.data.text("id"),"enabled":true])}
        else{try await store.rpc("suggest",["owner":sheet.data.text("owner_id"),"habit":sheet.data.text("habit_id"),"log_day":sheet.data.text("date"),"done": !sheet.data.object("habit").object("logs").flag(sheet.data.text("date")),"note":reason.trimmingCharacters(in:.whitespacesAndNewlines)])}
        try await store.refreshSocial();sent=true
    };if sent{dismiss()}}}.disabled(sheet.kind == "share" ? habit.isEmpty : reason.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || reason.count>240)}}
    .onAppear{habit=store.habits.first(where:{!$0.flag("archived")})?.text("id") ?? ""}
    }}
}
struct AccountExport:FileDocument {
    static var readableContentTypes:[UTType]{[.json]}
    var data:Data
    init(data:Data){self.data=data}
    init(configuration:ReadConfiguration)throws{data=configuration.file.regularFileContents ?? Data()}
    func fileWrapper(configuration:WriteConfiguration)throws->FileWrapper{FileWrapper(regularFileWithContents:data)}
}
struct ProfileView:View {
    @EnvironmentObject var store:Store
    var replayTutorial:()->Void
    @State private var export=false
    @State private var signout=false
    @State private var deleteConfirmation=false
    @State private var deletePhrase=""
    @State private var timezone="Europe/London"
    var body:some View{List{
        Section{Text(store.state?.rows("users").first?.text("name") ?? "You").font(.title);Text(store.user.text("email")).foregroundStyle(.secondary)}
        Section("Your progress"){LabeledContent("Habit points",value:"\(store.points)");LabeledContent("Level",value:"\(Int(sqrt(Double(store.points)/100))+1)");LabeledContent("Accountability partners",value:"\(store.social.rows("friends").count)")}
        Section("Help"){NavigationLink("How Katheko works"){HelpView()};Button("Replay tutorial",action:replayTutorial)}
        Section("Resources") {
            Text("Explore ideas from Mind & Method to build habits, reflect and try new tools in daily life.")
            Link("Read Mind & Method", destination: URL(string: "https://malavbadrakiya.blogspot.com/search/label/Mind%20%26%20Method")!)
        }
        Section("Calendar"){Picker("Account timezone",selection:$timezone){ForEach(TimeZone.knownTimeZoneIdentifiers,id:\.self){Text($0).tag($0)}};Button("Save timezone"){Task{await store.perform{try await store.save{$0["timezone"]=timezone}}}}}
        Section("Your data"){Button("Export account"){export=true};Button("Reload cloud data"){Task{await store.perform{try await store.load();try await store.refreshSocial()}}};Button("Sign out",role:.destructive){signout=true};Button("Delete account",role:.destructive){deletePhrase="";deleteConfirmation=true}}
    }.navigationTitle("Personal space.").onAppear{timezone=store.state?.text("timezone") ?? "Europe/London"}
    .task{await store.perform{try await store.refreshSocial()}}
    .confirmationDialog("Sign out?",isPresented:$signout){Button("Sign out",role:.destructive){Task{await store.signOut()}}}
    .alert("Permanently delete your account?",isPresented:$deleteConfirmation){TextField("Type DELETE",text:$deletePhrase);Button("Cancel",role:.cancel){};Button("Delete",role:.destructive){Task{await store.deleteAccount()}}.disabled(deletePhrase != "DELETE")}message:{Text("Your account, habits, friendships and archived records will be removed. This cannot be undone.")}
    .fileExporter(isPresented:$export,document:AccountExport(data:(try? JSONSerialization.data(withJSONObject:store.state ?? [:],options:[.prettyPrinted,.sortedKeys])) ?? Data()),contentType:.json,defaultFilename:"katheko-account-\(store.today)"){result in if case .failure(let e)=result{store.message=e.localizedDescription}}
    }
}
struct HelpView:View {
    var body:some View{List{
        Section("The basic rhythm"){Text("Log a habit on the day you complete it. Build habits mark an action done; break habits mark a day you successfully avoided the behaviour. Weekly targets are the main measure of consistency.")}
        Section("Days, weeks and months"){Text("Weeks run Monday–Sunday. Monthly targets account for each eligible day and changing weekly targets. Future days never count as complete, and changing the visible period does not change your data.")}
        Section("Points"){LabeledContent("Log a habit",value:"+10");LabeledContent("Reach its weekly target",value:"+30");Text("Undoing a log recalculates points. Your level is derived from your total points. Earlier V1 seasons, loops, notes and XP remain available in your account export.").foregroundStyle(.secondary)}
        Section("Friends and privacy"){Text("Friends only see habits you explicitly share. They can suggest corrections to shared history, but you decide whether to apply them. Stop sharing removes their access without deleting your habit.")}
        Section("Archived habits"){Text("Archiving keeps a habit and its history out of active views. You can restore it later. Permanent deletion is only available after archiving and cannot be undone.")}
    }.navigationTitle("How Katheko works").navigationBarTitleDisplayMode(.inline)}
}
