# Consumer rules from older Jetpack/Firebase libraries omit constructors required under R8 Full Mode.
-keep class * extends androidx.room.RoomDatabase {
    void <init>();
}
-keep class * extends androidx.work.InputMerger {
    void <init>(...);
}
-keep public class * extends androidx.glance.appwidget.action.ActionCallback {
    void <init>();
}
-keep class * implements com.google.firebase.components.ComponentRegistrar {
    void <init>();
}
-keep class * implements androidx.versionedparcelable.VersionedParcelable {
    void <init>();
}
