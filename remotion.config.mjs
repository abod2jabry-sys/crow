import { Config } from "@remotion/cli/config";

Config.setVideoImageFormat("jpeg");
Config.setOverwriteOutput(true);
Config.setAudioCodec("aac");
Config.setVideoCodec("h264");
Config.setConcurrency(4);
