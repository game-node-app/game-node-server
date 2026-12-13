import { IsNotEmpty, IsOptional, IsString, Length } from "class-validator";
import {
    PROFILE_USERNAME_MAX_LENGTH,
    PROFILE_USERNAME_MIN_LENGTH,
} from "../profile-slug";

export class CreateProfileDto {
    @IsString()
    @Length(PROFILE_USERNAME_MIN_LENGTH, PROFILE_USERNAME_MAX_LENGTH)
    @IsNotEmpty()
    username: string;
    @IsString()
    @Length(1, 240)
    @IsOptional()
    bio: string;
}
