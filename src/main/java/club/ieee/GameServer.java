package club.ieee;

import com.sun.net.httpserver.*;
import com.google.zxing.*;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;
import java.io.*;
import java.awt.image.BufferedImage;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import javax.imageio.ImageIO;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.*;

/**
 * Small, single-process HTTP server for the game. Room state stays in memory.
 * The HTTP API and its state transitions live here; the browser UI lives in {@code web/}.
 * See README.md for routes, setup, and the main code paths.
 */
public class GameServer {
  static final Path ROOT=Path.of(".").toAbsolutePath().normalize();
  static final Map<String, Person> PEOPLE=new LinkedHashMap<>();
  static final Map<String,Long> ADMIN_TOKENS=new ConcurrentHashMap<>();
  static Room room;
  record Person(String name,String category,String image,String fact) {}
  static class Player { String id,name,answer=""; int score,answers,correctAnswers; Player(String id,String name){this.id=id;this.name=name;} }
  static class Room { String code; LinkedHashMap<String,Player> players=new LinkedHashMap<>(); List<Person> deck=new ArrayList<>(); int index=-1; String phase="lobby"; long deadline; boolean timedAnswers; int correct,answered; Room(String code){this.code=code;} }
  /** Loads the image-backed question bank and starts the API and static-file handlers. */
  public static void main(String[] args)throws Exception {
    loadPeople(); int port=Integer.parseInt(System.getenv().getOrDefault("PORT","8080"));
    HttpServer server=HttpServer.create(new InetSocketAddress(port),0); server.setExecutor(Executors.newCachedThreadPool());
    server.createContext("/api/",GameServer::api); server.createContext("/assets/",GameServer::asset); server.createContext("/",GameServer::staticFile);
    server.start(); System.out.println("Computer Scientist or Serial Killer running at http://localhost:"+port);
  }
  /**
   * Builds the question bank from the two category folders. Each image filename without
   * its extension becomes the display name, so keep image filenames human-readable.
   */
  static void loadPeople()throws IOException {
    for(String category:List.of("Computer Scientists","Serial Killers")) { Path dir=ROOT.resolve(category); if(!Files.isDirectory(dir))continue;
      try(var files=Files.list(dir)){for(Path p:files.filter(Files::isRegularFile).toList()){String name=p.getFileName().toString().replaceFirst("\\.[^.]+$",""); PEOPLE.put(category+"/"+p.getFileName(),new Person(name,category,p.getFileName().toString(),fact(name,category)));}}
    }
  }
  /** Returns the hand-written reveal fact, or a category fallback when none is listed. */
  static String fact(String n,String c){Map<String,String> f=Map.ofEntries(
    Map.entry("Ada Lovelace","Often described as the first computer programmer, she wrote notes on Charles Babbage’s proposed Analytical Engine in the 1840s."),Map.entry("Alan Turing","A pioneering mathematician whose work on codebreaking and theoretical computing helped shape modern computer science."),Map.entry("Jean E Sammet","A computer scientist who helped develop COBOL and documented the history of programming languages."),Map.entry("Alan Perlis","The first recipient of the Turing Award, recognized for foundational contributions to programming languages."),Map.entry("John Mauchly","Co-designed ENIAC, one of the earliest general-purpose electronic computers, and co-founded the company behind UNIVAC."),Map.entry("Gerald Jay Sussman","MIT computer scientist and co-author of Structure and Interpretation of Computer Programs."),Map.entry("Tarn Adams","Co-created Dwarf Fortress, a famously detailed simulation game, with his brother Zach."),Map.entry("Bertrand Meyer","Created the Eiffel programming language and developed influential ideas about software design by contract."),Map.entry("Leslie Lamport","A computer scientist known for foundational work on distributed systems and the LaTeX document preparation system."),Map.entry("Guido van Rossum","Created Python, a programming language designed to emphasize readability."),Map.entry("Randy Kraft","An American serial killer convicted of murdering multiple young men in California."),Map.entry("Herb Baumeister","An American serial killer linked to murders in Indiana during the 1980s and 1990s."),Map.entry("John Christie","A British serial killer convicted of multiple murders committed in London."),Map.entry("Francisco Acevedo","An Argentine serial killer known as the San Isidro serial killer."),Map.entry("Anatoly Onoprienko","A Ukrainian serial killer convicted of murdering 52 people in the 1980s and 1990s."),Map.entry("Andrei Chikatilo","A Soviet serial killer convicted of murdering 52 people."),Map.entry("Jeffrey Dahmer","An American serial killer convicted of murdering 17 men and boys."),Map.entry("Dorothea Puente","An American serial killer convicted of murdering residents of her Sacramento boarding house."),Map.entry("Herman Allen","An American serial killer convicted of murdering multiple people in California."),Map.entry("Edward J Adams","An American serial killer convicted of murdering multiple women in the 1920s."));
    return f.getOrDefault(n,c.equals("Computer Scientists")?"A computer scientist whose work contributed to the history of computing.":"A serial killer whose crimes were investigated and prosecuted by law enforcement."); }
  /**
   * Routes JSON requests. Room mutations are synchronized because players and the host
   * share one room; admin-only routes validate the X-Admin-Token header.
   */
  static void api(HttpExchange x)throws IOException {
    String path=x.getRequestURI().getPath();
    if(path.equals("/api/qr")){serveQr(x);return;}
    String method=x.getRequestMethod(), body=new String(x.getRequestBody().readAllBytes(),StandardCharsets.UTF_8); Map<String,String> in=parse(body); String result;
    synchronized(GameServer.class){ try {
      switch(path){
        case "/api/admin-login" -> {String configured=System.getenv("ADMIN_PASSWORD");if(configured==null||configured.isBlank())throw new IllegalArgumentException("Admin login is not configured. Set ADMIN_PASSWORD and restart the server.");if(!constantTimeEquals(configured,in.getOrDefault("password","")))throw new IllegalArgumentException("Incorrect admin password.");String token=UUID.randomUUID().toString();ADMIN_TOKENS.put(token,System.currentTimeMillis()+12*60*60*1000L);result="{\"token\":"+q(token)+"}";}
        case "/api/room" -> {requireAdmin(x);room=new Room(randomCode()); result="{\"code\":"+q(room.code)+"}";}
        case "/api/join" -> {requireRoom(in);String name=in.getOrDefault("name","").trim(); if(name.isBlank()||name.length()>24)throw new IllegalArgumentException("Enter a name up to 24 characters."); if(room.players.values().stream().anyMatch(p->p.name.equalsIgnoreCase(name)))throw new IllegalArgumentException("That name is already taken in this room."); String id=UUID.randomUUID().toString(); room.players.put(id,new Player(id,name));result="{\"id\":"+q(id)+",\"code\":"+q(room.code)+"}";}
        case "/api/state" -> {boolean adminView=isAdminPath(in);if(adminView){requireAdmin(x);requireRoom(in);}else requireRoom(in);advanceTimer();result=state(in.get("id"),adminView);}
        case "/api/start" -> {requireAdmin(x);requireRoom(in);if(room.players.isEmpty())throw new IllegalArgumentException("Wait for at least one player to join.");room.deck=new ArrayList<>(PEOPLE.values());Collections.shuffle(room.deck);room.index=-1;room.phase="question";nextQuestion();result=state(null,true);}
        case "/api/next" -> {requireAdmin(x);requireRoom(in);advancePhase();result=state(null,true);}
        case "/api/end" -> {requireAdmin(x);requireRoom(in);room.phase="ended";result=state(null,true);}
        case "/api/settings" -> {requireAdmin(x);requireRoom(in);room.timedAnswers="true".equals(in.get("timedAnswers"));if(room.phase.equals("answer"))room.deadline=room.timedAnswers?System.currentTimeMillis()+7000:0;result=state(null,true);}
        case "/api/answer" -> {requireRoom(in);Player p=room.players.get(in.get("id"));if(p==null)throw new IllegalArgumentException("Player not found.");if(!room.phase.equals("question"))throw new IllegalArgumentException("Answers are closed for this question.");String a=in.getOrDefault("answer","");if(!a.equals("Computer Scientists")&&!a.equals("Serial Killers"))throw new IllegalArgumentException("Choose one of the two answers.");if(p.answer.isEmpty()){p.answer=a;room.answered++;if(room.answered==room.players.size())advancePhase();}result=state(p.id,false);}
        default -> {x.sendResponseHeaders(404,-1);return;}
      }
    }catch(Exception e){result="{\"error\":"+q(e.getMessage()==null?"Something went wrong.":e.getMessage())+"}";x.getResponseHeaders().set("Content-Type","application/json");send(x,result);return;}}
    x.getResponseHeaders().set("Content-Type","application/json; charset=utf-8");send(x,result);
  }
  /** Encodes a join URL to PNG locally; this endpoint does not call a third-party service. */
  static void serveQr(HttpExchange x)throws IOException {
    String text="";String query=x.getRequestURI().getRawQuery();
    if(query!=null)for(String part:query.split("&")){int split=part.indexOf('=');if(split>0&&part.substring(0,split).equals("text"))text=URLDecoder.decode(part.substring(split+1),StandardCharsets.UTF_8);}
    if(text.isBlank()||text.length()>2048){x.sendResponseHeaders(400,-1);return;}
    try {
      Map<EncodeHintType,Object> hints=Map.of(EncodeHintType.ERROR_CORRECTION,ErrorCorrectionLevel.M,EncodeHintType.MARGIN,2);
      BitMatrix matrix=new MultiFormatWriter().encode(text,BarcodeFormat.QR_CODE,256,256,hints);
      BufferedImage image=new BufferedImage(matrix.getWidth(),matrix.getHeight(),BufferedImage.TYPE_INT_RGB);
      for(int y=0;y<matrix.getHeight();y++)for(int col=0;col<matrix.getWidth();col++)image.setRGB(col,y,matrix.get(col,y)?0xFF172C27:0xFFFFFFFF);
      ByteArrayOutputStream bytes=new ByteArrayOutputStream();ImageIO.write(image,"png",bytes);byte[] png=bytes.toByteArray();
      x.getResponseHeaders().set("Content-Type","image/png");x.getResponseHeaders().set("Cache-Control","public, max-age=3600");x.sendResponseHeaders(200,png.length);try(OutputStream out=x.getResponseBody()){out.write(png);}
    }catch(WriterException e){x.sendResponseHeaders(400,-1);}
  }
  /** Advances timed question/reveal phases when a client next polls room state. */
  static void advanceTimer(){if(room!=null&&room.phase.equals("question")&&System.currentTimeMillis()>=room.deadline)advancePhase();else if(room!=null&&room.phase.equals("answer")&&room.timedAnswers&&System.currentTimeMillis()>=room.deadline)advancePhase();}
  /** Starts the next shuffled person, clearing the previous round's submitted choices. */
  static void nextQuestion(){room.index++;room.answered=0;for(Player p:room.players.values())p.answer="";if(room.index>=room.deck.size()){room.phase="ended";return;}room.phase="question";room.deadline=System.currentTimeMillis()+20000;}
  /** Scores submitted answers and moves from the question to its reveal or next round. */
  static void advancePhase(){if(room.phase.equals("question")){Person p=room.deck.get(room.index);for(Player u:room.players.values()){if(!u.answer.isEmpty()){u.answers++;if(p.category.equals(u.answer)){u.score++;u.correctAnswers++;room.correct++;}}}room.phase="answer";room.deadline=room.timedAnswers?System.currentTimeMillis()+7000:0;}else if(room.phase.equals("answer"))nextQuestion();}
  /**
   * Serializes a room snapshot. During a question, player views do not reveal the person's
   * identity. Only admin views receive aggregate answer counts.
   */
  static String state(String id,boolean adminView){if(room==null)return "{\"error\":\"No active room.\"}";Person p=(room.index>=0&&room.index<room.deck.size())?room.deck.get(room.index):null;int left=room.phase.equals("question")||(room.phase.equals("answer")&&room.timedAnswers)?(int)Math.max(0,(room.deadline-System.currentTimeMillis()+999)/1000):0;long computerPicks=room.players.values().stream().filter(u->u.answer.equals("Computer Scientists")).count(),killerPicks=room.players.values().stream().filter(u->u.answer.equals("Serial Killers")).count();String answerCounts=adminView?"{\"computerScientists\":"+computerPicks+",\"serialKillers\":"+killerPicks+"}":"null";
    List<Player> ranked=room.players.values().stream().sorted(Comparator.comparingInt((Player u)->u.score).reversed().thenComparing(u->u.name,String.CASE_INSENSITIVE_ORDER)).toList();StringBuilder players=new StringBuilder("[");int i=0;for(Player u:ranked){if(i>0)players.append(',');int rank=i+1;i++;players.append("{\"name\":").append(q(u.name)).append(",\"score\":").append(u.score).append(",\"rank\":").append(rank).append(",\"correct\":").append(u.correctAnswers).append(",\"answers\":").append(u.answers).append(",\"accuracy\":").append(u.answers==0?0:Math.round(100.0*u.correctAnswers/u.answers)).append(",\"answered\":").append(!u.answer.isEmpty()).append('}');}players.append(']');
    StringBuilder s=new StringBuilder("{\"code\":").append(q(room.code)).append(",\"phase\":").append(q(room.phase)).append(",\"round\":").append(room.index+1).append(",\"total\":").append(room.deck.size()).append(",\"seconds\":").append(left).append(",\"timedAnswers\":").append(room.timedAnswers).append(",\"answerCounts\":").append(answerCounts).append(",\"players\":").append(players).append(",\"myAnswer\":").append(q(findAnswer(id))).append(",\"person\":");
    if(p==null)s.append("null");else if(id!=null&&room.phase.equals("question"))s.append("{\"image\":").append(q("/assets/"+url(p.category)+"/"+url(p.image))).append('}');else s.append("{\"name\":").append(q(p.name)).append(",\"category\":").append(q(p.category)).append(",\"image\":").append(q("/assets/"+url(p.category)+"/"+url(p.image))).append(",\"fact\":").append(q(p.fact)).append('}');
    int high=room.players.values().stream().mapToInt(u->u.score).max().orElse(0);List<String>w=room.players.values().stream().filter(u->u.score==high).map(u->q(u.name)).toList();return s.append(",\"winner\":").append(room.phase.equals("ended")?(w.isEmpty()?"[]":"["+String.join(",",w)+"]"):"null").append(",\"correct\":").append(room.correct).append('}').toString();}
  static String findAnswer(String id){Player p=room.players.get(id);return p==null?"":p.answer;}
  static void requireRoom(Map<String,String> m){if(room==null||!room.code.equalsIgnoreCase(m.getOrDefault("code","")))throw new IllegalArgumentException("Room not found. Check the room code.");}
  static boolean isAdminPath(Map<String,String> m){return "true".equals(m.get("admin"));}
  static void requireAdmin(HttpExchange x){String token=x.getRequestHeaders().getFirst("X-Admin-Token");Long expires=ADMIN_TOKENS.get(token);if(token==null||expires==null||expires<System.currentTimeMillis()){if(token!=null)ADMIN_TOKENS.remove(token);throw new IllegalArgumentException("Admin session expired. Sign in again.");}}
  static boolean constantTimeEquals(String a,String b){return java.security.MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8),b.getBytes(StandardCharsets.UTF_8));}
  static String randomCode(){String chars="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";StringBuilder b=new StringBuilder();Random r=new Random();for(int i=0;i<5;i++)b.append(chars.charAt(r.nextInt(chars.length())));return b.toString();}
  static Map<String,String> parse(String s){Map<String,String> m=new HashMap<>();Matcher a=Pattern.compile("\"([^\"]+)\"\\s*:\\s*(?:\"((?:\\\\.|[^\"])*)\"|([^,}]+))").matcher(s);while(a.find()){String v=a.group(2)!=null?a.group(2):a.group(3).trim();m.put(a.group(1),v.replace("\\\"","\"").replace("\\n","\n").replace("\\\\","\\"));}return m;}
  static String q(String s){if(s==null)return "null";return "\""+s.replace("\\","\\\\").replace("\"","\\\"").replace("\n","\\n").replace("\r","")+"\"";}
  static String url(String s){return URLEncoder.encode(s,StandardCharsets.UTF_8).replace("+","%20");}
  static void send(HttpExchange x,String s)throws IOException{byte[]b=s.getBytes(StandardCharsets.UTF_8);x.sendResponseHeaders(200,b.length);try(OutputStream o=x.getResponseBody()){o.write(b);}}
  static void asset(HttpExchange x)throws IOException{String raw=x.getRequestURI().getPath().substring("/assets/".length());Path p=ROOT.resolve(URLDecoder.decode(raw,StandardCharsets.UTF_8)).normalize();if(!p.startsWith(ROOT)||!Files.isRegularFile(p)){x.sendResponseHeaders(404,-1);return;}x.getResponseHeaders().set("Content-Type",Files.probeContentType(p));byte[]b=Files.readAllBytes(p);x.sendResponseHeaders(200,b.length);try(OutputStream o=x.getResponseBody()){o.write(b);}}
  static void staticFile(HttpExchange x)throws IOException{String raw=x.getRequestURI().getPath();if(raw.startsWith("/api/")||raw.startsWith("/assets/")){x.sendResponseHeaders(404,-1);return;}Path p=ROOT.resolve("web"+(raw.equals("/")?"/index.html":raw)).normalize();if(!p.startsWith(ROOT.resolve("web"))||!Files.isRegularFile(p))p=ROOT.resolve("web/index.html");x.getResponseHeaders().set("Content-Type",Files.probeContentType(p));byte[]b=Files.readAllBytes(p);x.sendResponseHeaders(200,b.length);try(OutputStream o=x.getResponseBody()){o.write(b);}}
}
