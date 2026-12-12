# WorkManager 2.7.1 (transitive via Glance) bundles Room 2.2.5 whose pre-R8-Full-Mode
# consumer rules keep the classes below without retaining their reflective no-arg constructors.
-keep class * extends androidx.room.RoomDatabase {
    <init>();
}
-keep class * extends androidx.work.InputMerger {
    <init>();
}

# Future-proofing if packageScope is widened beyond androidx/kotlin/kotlinx.
-keep public class * extends androidx.glance.appwidget.action.ActionCallback {
    public <init>();
}
-keep class * implements com.google.firebase.components.ComponentRegistrar {
    <init>();
}
